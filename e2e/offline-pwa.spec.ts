import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { completeOnboarding } from "./helpers";

const HARNESS = readFileSync(
  join(process.cwd(), "e2e-pw/harness-dist/persistence-harness.mjs"),
  "utf8",
);
const BASE = "/today/";

async function waitForServiceWorker(page: import("@playwright/test").Page) {
  await page.waitForFunction(
    () => "serviceWorker" in navigator && navigator.serviceWorker.controller !== null,
    null,
    {
      timeout: 15_000,
    },
  );
  // Controller changes trigger an app reload. Navigating to the current URL here makes sure
  // subsequent assertions inspect a stable controlled document in both engines.
  try {
    await page.goto(page.url());
  } catch (error) {
    if (!(error instanceof Error) || !error.message.includes("interrupted by another navigation"))
      throw error;
    // This is the app's expected controllerchange reload; wait for its document to finish.
    await page.waitForLoadState("load");
  }
  const activeWorker = await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    return Boolean(
      registration?.active?.state === "activated" && navigator.serviceWorker.controller,
    );
  });
  expect(activeWorker).toBe(true);
}

async function addPanamBench(page: import("@playwright/test").Page) {
  await page.addScriptTag({ type: "module", content: HARNESS });
  await page.waitForFunction(() => typeof window.PanamBench !== "undefined", null, {
    timeout: 15_000,
  });
}

test("initial online load registers service worker, caches shell, offline reload/navigation preserves onboarding", async ({
  page,
  context,
}) => {
  await completeOnboarding(page);
  await waitForServiceWorker(page);

  const manifest = await page.evaluate(async () => {
    const response = await fetch("/manifest.webmanifest");
    return response.json();
  });
  expect(manifest.start_url).toBe("/today/");
  expect(manifest.scope).toBe("/");
  expect(manifest.display).toBe("standalone");
  expect(manifest.icons.length).toBeGreaterThanOrEqual(3);

  const cachedUrls = await page.evaluate(async () => {
    const keys = await caches.keys();
    const entries: string[] = [];
    for (const key of keys) {
      const cache = await caches.open(key);
      const requests = await cache.keys();
      entries.push(...requests.map((request) => new URL(request.url).pathname));
    }
    return entries;
  });
  const cacheNames = await page.evaluate(async () => caches.keys());
  const { version } = await page.evaluate(async () => {
    const response = await fetch("/sw-precache.json");
    return response.json();
  });
  expect(cacheNames).toContain(`${version}-shell`);
  expect(cacheNames).toContain(`${version}-assets`);
  expect(cachedUrls).toContain("/today/");
  expect(cachedUrls).toContain("/login/");
  expect(cachedUrls).toContain("/offline.html");
  expect(cachedUrls.some((url) => url.startsWith("/_next/static/"))).toBe(true);
  expect(cachedUrls.some((url) => url.includes("oauth") || url.includes("token"))).toBe(false);

  await context.setOffline(true);
  expect(await page.evaluate(() => navigator.onLine)).toBe(false);

  await page.reload();
  await expect(page).toHaveURL(/\/today\/?$/);
  await expect(page.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible();
  await expect(page.getByText(/Offline\. Local data remains available/)).toBeVisible();

  await page.goto("/flow/");
  await expect(page.getByRole("heading", { level: 1, name: "Transactions" })).toBeVisible();

  await page.goto("/today/");
  await expect(page.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible();

  // Persisted onboarding from IndexedDB; no app re-onboarding while offline.
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible();

  await context.setOffline(false);
  expect(await page.evaluate(() => navigator.onLine)).toBe(true);
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible();
});

test("offline representative repository CRUD, calculation, event rebuild and backup use real implementation", async ({
  page,
  context,
}) => {
  await page.goto(BASE);
  await waitForServiceWorker(page);
  await addPanamBench(page);

  const name = `panam-offline-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  await context.setOffline(true);

  const result = await page.evaluate(async (dbName) => {
    const B = window.PanamBench!;
    const db = await B.reset(dbName);
    try {
      const accountId = await B.seedBank(db, "offline-bank", 100_000);
      // CRUD create
      const txId = await B.createTx(db, {
        amountMinor: 5_000,
        occurredAt: 1_700_000_000_000,
        localDate: "2026-01-01",
        note: "offline",
        type: "expense",
        accountId,
        isSplit: false,
        isLendingRepayment: false,
        isCardPaymentSettlement: false,
      });

      // CRUD read before update
      const txCountBefore = await B.txCount(db);
      const balanceBefore = await B.balance(db, accountId);

      // CRUD update: reverse old + apply new atomically
      const updated = await B.updateTx(db, txId, { amountMinor: 4_000, note: "offline-updated" });
      const updatedAmount = updated?.amountMinor ?? null;
      const balanceAfterUpdate = await B.balance(db, accountId);

      const beforeBackup = await B.exportV2(db);
      const rebuilt = await B.rebuildEvents(db);
      const recalculated = await B.recalculateBalances(db);
      const integrity = await B.integrity(db);

      // backup/restore while offline
      const restored = await B.restore(db, beforeBackup);
      const txCountAfter = await B.txCount(db);
      const balanceAfter = await B.balance(db, accountId);
      const integrityAfter = await B.integrity(db);

      // CRUD delete after backup; real reverse + cascade + nullify
      const removed = await B.removeTx(db, txId);
      const txCountAfterDelete = await B.txCount(db);
      const balanceAfterDelete = await B.balance(db, accountId);
      const integrityAfterDelete = await B.integrity(db);

      return {
        txId,
        txCountBefore,
        txCountAfter,
        txCountAfterDelete,
        balanceBefore,
        balanceAfterUpdate,
        balanceAfter,
        balanceAfterDelete,
        updatedAmount,
        removed,
        rebuilt,
        recalculated,
        integrityOk: integrity.ok,
        restoredOk: restored.ok,
        integrityAfterOk: integrityAfter.ok,
        integrityAfterDeleteOk: integrityAfterDelete.ok,
        offline: !navigator.onLine,
      };
    } finally {
      db.close();
      await B.closeDelete({ close() {} } as never, dbName).catch(() => undefined);
    }
  }, name);

  expect(result.txId).toBeTruthy();
  expect(result.txCountBefore).toBe(1);
  expect(result.txCountAfter).toBe(1);
  expect(result.txCountAfterDelete).toBe(0);
  expect(result.balanceBefore).toBe(95_000);
  expect(result.updatedAmount).toBe(4_000);
  expect(result.balanceAfterUpdate).toBe(96_000);
  expect(result.balanceAfter).toBe(96_000);
  expect(result.balanceAfterDelete).toBe(100_000);
  expect(result.removed).toBe(true);
  expect(result.integrityOk).toBe(true);
  expect(result.restoredOk).toBe(true);
  expect(result.integrityAfterOk).toBe(true);
  expect(result.integrityAfterDeleteOk).toBe(true);
  expect(result.offline).toBe(true);

  await context.setOffline(false);
});

test("service-worker update removes obsolete caches and preserves IndexedDB data", async ({
  page,
}) => {
  await page.goto(BASE);
  await waitForServiceWorker(page);
  await addPanamBench(page);

  const name = `panam-sw-update-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  await page.evaluate(async (dbName) => {
    const B = window.PanamBench!;
    const db = await B.reset(dbName);
    const accountId = await B.seedBank(db, "sw-bank", 100_000);
    await B.createTx(db, {
      amountMinor: 1_000,
      occurredAt: 1,
      localDate: "2026-01-01",
      note: "preserve",
      type: "expense",
      accountId,
      isSplit: false,
      isLendingRepayment: false,
      isCardPaymentSettlement: false,
    });
    db.close();
  }, name);

  await page.evaluate(async () => {
    const obsolete = await caches.open("panam-old-test-cache");
    await obsolete.put("/old-asset", new Response("old"));
    const registrations = await navigator.serviceWorker.getRegistrations();
    await Promise.all(registrations.map((registration) => registration.unregister()));
  });

  const controllerReload = page.waitForEvent("framenavigated", {
    predicate: (frame) => frame === page.mainFrame(),
  });
  await page.evaluate(() => {
    // Registration activates a new controller; the app intentionally reloads on controllerchange.
    void navigator.serviceWorker
      .register("/sw.js?v=update-test", { scope: "/", updateViaCache: "none" })
      .catch(() => undefined);
  });
  await controllerReload;

  await page.waitForFunction(
    () =>
      navigator.serviceWorker.controller?.scriptURL.includes("update-test") === true &&
      navigator.serviceWorker.controller.state === "activated",
    null,
    { timeout: 15_000 },
  );

  const expectedShellCache = await page.evaluate(async () => {
    const response = await fetch("/sw-precache.json");
    const manifest = (await response.json()) as { version: string };
    return `${manifest.version}-shell`;
  });
  const expectedAssetCache = expectedShellCache.replace(/-shell$/, "-assets");

  await page.waitForFunction(
    async () => !(await caches.keys()).includes("panam-old-test-cache"),
    null,
    { timeout: 5_000 },
  );
  const keys = await page.evaluate(async () => caches.keys());
  expect(keys).not.toContain("panam-old-test-cache");
  expect(keys).toContain(expectedShellCache);
  expect(keys).toContain(expectedAssetCache);

  await addPanamBench(page);
  const preserved = await page.evaluate(async (dbName) => {
    const B = window.PanamBench!;
    const db = await B.open(dbName);
    const out = {
      tx: await B.txCount(db),
      balance: await B.balance(db, (await db.accounts.toArray())[0]?.id ?? ""),
      integrityOk: (await B.integrity(db)).ok,
    };
    db.close();
    await B.closeDelete({ close() {} } as never, dbName).catch(() => undefined);
    return out;
  }, name);

  expect(preserved.tx).toBe(1);
  expect(preserved.balance).toBe(99_000);
  expect(preserved.integrityOk).toBe(true);
});
