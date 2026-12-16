import { readFile } from "node:fs/promises";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import type { z } from "zod";

import type { payloadSchema } from "../src/data/backup/v2";
import { makeUpdatedExport, readManifest, serveCr3Export } from "../e2e-pw/cr3-server";
import { completeOnboarding, finishLocalOnboarding } from "./helpers";

test.skip(process.env.PANAM_RESTRICTED_PREVIEW !== "1", "Requires the restricted preview export");

type Backup = z.infer<typeof payloadSchema>;
const bankName = "DEP2 synthetic bank";
const description = "DEP2 synthetic expense";

async function downloadBackup(page: Page) {
  await page.goto("/backup/");
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Download web backup (V2)" }).click(),
  ]);
  const path = await download.path();
  return { path, backup: JSON.parse(await readFile(path, "utf8")) as Backup };
}

function monitorNetwork(context: BrowserContext, origin: string, requests: Set<string>) {
  context.on("request", (request) => {
    const url = new URL(request.url());
    if (url.protocol === "http:" || url.protocol === "https:")
      requests.add(`${request.method()} ${url.origin}${url.pathname}`);
  });
  // Prevent any unexpected provider request from leaving the test machine.
  return context.route(
    (url) => /^https?:$/.test(url.protocol) && url.origin !== origin,
    (route) => route.abort(),
  );
}

function unexpectedRequests(requests: Set<string>, origin: string) {
  return [...requests].filter((request) => {
    const [method, destination] = request.split(" ", 2);
    const url = new URL(destination!);
    return (
      (method !== "GET" && method !== "HEAD") ||
      url.origin !== origin ||
      url.pathname === "/api" ||
      url.pathname.startsWith("/api/")
    );
  });
}

async function seedStoredIntegrations(page: Page) {
  await page.goto("/offline.html");
  await page.addScriptTag({
    type: "module",
    content: await readFile("e2e-pw/harness-dist/persistence-harness.mjs", "utf8"),
  });
  await page.waitForFunction(() => Boolean(window.PanamBench));
  await page.evaluate(async () => {
    const harness = window.PanamBench!;
    const db = await harness.open("panam");
    try {
      const unit = harness.unitOfWorkFor(db);
      const vault = harness.secretsService(unit.ctx);
      for (const [refId, plaintext] of [
        [
          "google",
          JSON.stringify({
            accessToken: "synthetic-google",
            expiresAt: Date.now() + 3_600_000,
            scope: "synthetic",
            tokenType: "Bearer",
          }),
        ],
        [
          "google-identity",
          JSON.stringify({
            sub: "synthetic",
            email: "dep2@example.invalid",
            name: "DEP2 stored Google profile",
            picture: "https://dep2-identity.example.invalid/avatar.png",
          }),
        ],
        ["upstox", "synthetic-upstox"],
      ] as const) {
        const saved = await vault.set({ kind: "oauth", refId, plaintext });
        if (!saved.ok) throw Error(saved.error.message);
      }
      await unit.settings.update({ autoEmailFetchEnabled: true, autoEmailFetchHour: 0 });
      const ownerId = "185f0c08-1c31-4df7-b406-2d19cbccefce";
      document.cookie = `panam_offline_owner=${ownerId}; Path=/`;
      localStorage.setItem(
        "panam.cloud.offline-owner",
        JSON.stringify({ ownerId, guest: false, expiresAt: Date.now() + 3_600_000 }),
      );
    } finally {
      db.close();
    }
  });
}

test("restricted export keeps local ledger, backup, offline shell and lock usable", async ({
  browser,
  context,
  page,
  baseURL,
}, testInfo) => {
  test.setTimeout(100_000);
  const origin = new URL(baseURL!).origin;
  const requests = new Set<string>();
  await monitorNetwork(context, origin, requests);
  const fresh = await browser.newContext({ baseURL: origin });
  await monitorNetwork(fresh, origin, requests);
  try {
    await completeOnboarding(page);
    await expect(page.locator('meta[name="panam-build"]')).toHaveAttribute(
      "content",
      "restricted-preview",
    );

    await page.goto("/accounts/new/");
    await page.getByLabel(/Account name/).fill(bankName);
    await page.getByLabel(/Account type/).selectOption("bank");
    await page.getByLabel(/Opening balance/).fill("1000.00");
    await page.getByRole("button", { name: "Add account" }).click();
    await expect(page.getByText(bankName, { exact: true })).toBeVisible();
    const initial = await downloadBackup(page);
    expect(initial.backup.accounts).toEqual([
      expect.objectContaining({ name: bankName, balanceMinor: 100_000 }),
    ]);
    expect(initial.backup.transactions).toEqual([]);

    await page.goto("/flow/new/");
    await page.getByLabel(/^Amount/).fill("23.45");
    await page.getByRole("button", { name: /^Account\b/ }).click();
    await page.locator("button[aria-pressed]").filter({ hasText: bankName }).click();
    await page.getByRole("button", { name: /^Category\b/ }).click();
    await page
      .locator("button[aria-pressed]")
      .filter({ hasText: /^Meal$/ })
      .click();
    await page.getByLabel("Description").fill(description);
    const date = await page.getByLabel(/^Date/).inputValue();
    await page.locator("main form").getByRole("button", { name: "Add transaction" }).click();
    await expect(page).toHaveURL(/\/flow\/?$/);
    await page.goto(`/flow/?date=${date}`);
    await page.reload();
    await expect(page.getByText(description, { exact: true })).toBeVisible();

    await seedStoredIntegrations(page);
    await page.goto("/email/");
    await expect(page.getByText("Manual PDF statements (local)")).toBeVisible();
    await expect(page.getByText("Hosted integrations are disabled in this preview.")).toBeVisible();
    await expect(page.getByRole("button", { name: /Gmail|Upstox/i })).toHaveCount(0);
    await page.goto("/profile/#connections");
    await expect(page.getByText("Hosted integrations are disabled in this preview.")).toBeVisible();
    await expect(page.getByText("DEP2 stored Google profile")).toHaveCount(0);
    await expect(
      page.getByRole("link", { name: /Google account|Google Drive|Upstox/ }),
    ).toHaveCount(0);
    await page.goto("/settings/#connections");
    await expect(page.getByText("Hosted integrations are disabled in this preview.")).toBeVisible();
    await expect(page.getByLabel("Check email when Panam opens")).toHaveCount(0);

    const original = await downloadBackup(page);
    await expect(page.getByText("Import from legacy iOS app")).toHaveCount(0);
    expect(original.backup.schemaVersion).toBe(2);
    expect(original.backup.settings.autoEmailFetchEnabled).toBe(true);
    expect(original.backup.accounts).toEqual([
      expect.objectContaining({ id: initial.backup.accounts[0]?.id, balanceMinor: 97_655 }),
    ]);
    expect(original.backup.transactions).toEqual([
      expect.objectContaining({
        accountId: initial.backup.accounts[0]?.id,
        note: description,
        amountMinor: 2_345,
        localDate: date,
        type: "expense",
      }),
    ]);
    expect(JSON.stringify(original.backup)).not.toMatch(/synthetic-google|synthetic-upstox/);

    const restoredPage = await fresh.newPage();
    await completeOnboarding(restoredPage);
    const empty = await downloadBackup(restoredPage);
    expect(empty.backup.accounts).toHaveLength(0);
    expect(empty.backup.transactions).toHaveLength(0);
    await restoredPage.getByLabel("Preview backup file").setInputFiles(original.path);
    await expect(restoredPage.getByText(/format native V2/)).toBeVisible();
    await restoredPage.getByLabel(/I confirm replacement/).check();
    await restoredPage.getByRole("button", { name: "Restore + replace" }).click();
    await expect(
      restoredPage.getByText(`Financial records ${original.backup.categories.length + 2}.`, {
        exact: true,
      }),
    ).toBeVisible();
    const restored = await downloadBackup(restoredPage);
    expect(restored.backup.accounts).toEqual(original.backup.accounts);
    expect(restored.backup.transactions).toEqual(original.backup.transactions);
    expect(restored.backup.settings.autoEmailFetchEnabled).toBe(true);
    await restoredPage.goto("/health/");
    await expect(restoredPage.getByText(/Checks passed/)).toBeVisible();
    await restoredPage.goto("/email/");
    await expect(
      restoredPage.getByText("Hosted integrations are disabled in this preview."),
    ).toBeVisible();

    await context.setOffline(true);
    await page.goto("/accounts/");
    await expect(page.getByText(bankName, { exact: true })).toBeVisible();
    await page.goto(`/flow/?date=${date}`);
    await expect(page.getByText(description, { exact: true })).toBeVisible();
    await context.setOffline(false);

    await page.goto("/settings/#security");
    const passphrase = "synthetic-preview-passphrase";
    await page.getByLabel("New local passphrase").fill(passphrase);
    await page.getByRole("button", { name: "Set passphrase and enable lock" }).click();
    const locked = page.getByRole("heading", { name: "Panam is locked" });
    await expect(locked).toBeVisible();
    await page.close();

    const cold = await context.newPage();
    await context.setOffline(true);
    await cold.goto("/accounts/");
    await expect(cold.getByRole("heading", { name: "Panam is locked" })).toBeVisible();
    await expect(cold.getByText(bankName, { exact: true })).toHaveCount(0);
    await expect(cold.getByRole("button", { name: "Recover app lock with Google" })).toHaveCount(0);
    await cold.getByLabel("App lock passphrase").fill(passphrase);
    await cold.getByRole("button", { name: "Unlock with passphrase" }).click();
    await expect(cold.getByText(bankName, { exact: true })).toBeVisible();
    await expect(cold.getByText("₹976.55", { exact: true }).first()).toBeVisible();

    // These deliberate probes bypass the browser observer and must hit the static server.
    for (const path of [
      "/api/session",
      "/api/auth/sign-in/social",
      "/api/workspace",
      "/api/sync/pull",
      "/api/financial-imports",
      "/api/financial-imports/statements/passwords",
      "/api/google/gmail",
      "/api/app-lock/recovery/start",
    ]) {
      expect((await restoredPage.request.get(path)).status()).toBe(404);
    }
    expect(unexpectedRequests(requests, origin)).toEqual([]);
    await testInfo.attach("financial-state", {
      body: JSON.stringify({
        startingBalanceMinor: 100_000,
        endingBalanceMinor: 97_655,
        transactions: restored.backup.transactions.map(({ amountMinor, note, type }) => ({
          amountMinor,
          note,
          type,
        })),
      }),
      contentType: "application/json",
    });
  } finally {
    await fresh.close();
    await testInfo.attach("network-destinations", {
      body: [...requests].sort().join("\n"),
      contentType: "text/plain",
    });
  }
});

test("restricted export replaces an older shell cache and preserves the local ledger", async ({
  context,
  page,
}, testInfo) => {
  test.setTimeout(45_000);
  const previousExport = await makeUpdatedExport("out", testInfo.outputPath("previous"));
  const before = await readManifest(previousExport);
  const after = await readManifest("out");
  expect(before.version).not.toBe(after.version);

  const server = await serveCr3Export(previousExport);
  const requests = new Set<string>();
  await monitorNetwork(context, server.origin, requests);
  try {
    await page.goto(server.origin + "/offline.html");
    await page.evaluate(() =>
      navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" }),
    );
    await expect
      .poll(() => page.evaluate(() => navigator.serviceWorker.controller?.state), {
        timeout: 15_000,
      })
      .toBe("activated");
    expect(await page.evaluate(() => caches.keys())).toContain(`${before.version}-shell`);

    await page.goto(server.origin + "/login/");
    await finishLocalOnboarding(page);

    await page.goto(server.origin + "/accounts/new/");
    await page.getByLabel(/Account name/).fill(bankName);
    await page.getByLabel(/Opening balance/).fill("1000.00");
    await page.getByRole("button", { name: "Add account" }).click();
    await expect(page.getByText(bankName, { exact: true })).toBeVisible();

    // Keep the update check in a controlled document without a competing app registration.
    await page.goto(server.origin + "/offline.html");
    expect(await page.evaluate(() => navigator.serviceWorker.controller?.state)).toBe("activated");
    server.serveUpdate("out");
    await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.getRegistration();
      if (!registration) throw Error("Missing service worker registration");
      await registration.update();
    });
    await expect
      .poll(
        async () => {
          const keys = await page.evaluate(() => caches.keys());
          return {
            updated: keys.includes(`${after.version}-shell`),
            obsolete: keys.some((key) => key.startsWith(`${before.version}-`)),
          };
        },
        { timeout: 15_000 },
      )
      .toEqual({ updated: true, obsolete: false });

    server.setOffline(true);
    await context.setOffline(true);
    await page.goto(server.origin + "/today/");
    await expect(page.locator('meta[name="panam-build"]')).toHaveAttribute(
      "content",
      "restricted-preview",
    );
    await expect(page.locator('meta[name="panam-cr3-shell"]')).toHaveCount(0);
    await page.goto(server.origin + "/accounts/");
    await expect(page.getByText(bankName, { exact: true })).toBeVisible();
    await expect(page.getByText("₹1,000.00", { exact: true }).first()).toBeVisible();
    expect(unexpectedRequests(requests, server.origin)).toEqual([]);
  } finally {
    await server.close();
    await testInfo.attach("worker-upgrade", {
      body: JSON.stringify({
        before: before.version,
        after: after.version,
        requests: [...requests].sort(),
      }),
      contentType: "application/json",
    });
  }
});
