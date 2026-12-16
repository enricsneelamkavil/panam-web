import { readFile } from "node:fs/promises";
import { devices, expect, test, type Page, type Response } from "@playwright/test";

import { serveAl1Export } from "../e2e-pw/al1-server";
import type { Workspace } from "../src/data/cloud/workspace";
import {
  cloudDatabaseName,
  checkpointKey,
  queuePrefix,
} from "../src/data/repositories/sync-outbox";
import { completeOnboarding, waitForServiceWorker } from "./helpers";

const ownerA = "7fdc3dce-82f2-4810-9911-4cf2470836b8";
const ownerB = "e82f885c-5865-49c0-93a4-5b83c2719aa2";
const epochA = "e11f52ad-8686-4d86-8ce4-02b9726e972a";
const epochB = "a97321e6-0b81-4b1a-87a5-e7c74654c118";
const passphrase = "synthetic-browser-passphrase";
const cloudPassphrase = "synthetic-cloud-passphrase";
const otherPassphrase = "other-synthetic-cloud-passphrase";
const bankA = "AL1 cloud bank";
const bankB = "AL1 other owner bank";
const offlineOwnerKey = "panam.cloud.offline-owner";

// serviceWorkers is intentionally NOT blocked here: this spec exercises actual
// SW control. Each test asserts navigator.serviceWorker.controller is active.
test.use({ baseURL: `http://localhost:${process.env.PANAM_E2E_PORT ?? 3100}` });

async function loadHarness(page: Page, origin = "") {
  await page.goto(origin + "/offline.html");
  await injectHarness(page);
}

async function injectHarness(page: Page) {
  if (await page.evaluate(() => Boolean(window.PanamBench))) return;
  await page.addScriptTag({
    type: "module",
    content: await readFile("e2e-pw/harness-dist/persistence-harness.mjs", "utf8"),
  });
  await page.waitForFunction(() => Boolean(window.PanamBench));
}

async function seed(page: Page, databaseName: string, label: string) {
  return page.evaluate(
    async ({ databaseName, label }) => {
      const repo = window.PanamBench!;
      const db = await repo.open(databaseName);
      try {
        const unit = repo.unitOfWorkFor(db);
        await repo.seedBank(db, label, 123_456);
        await unit.settings.update({ onboardingCompleted: true, autoLockMinutes: 0 });
        return await repo.captureWorkspace(unit.ctx);
      } finally {
        db.close();
      }
    },
    { databaseName, label },
  );
}

function accounts(page: Page) {
  return page.getByRole("heading", { level: 1, name: "Accounts", exact: true });
}

async function unlock(page: Page, value = passphrase) {
  const textbox = page.getByLabel("App lock passphrase");
  await textbox.waitFor({ state: "visible" });
  await textbox.fill(value);
  const button = page.getByRole("button", { name: "Unlock with passphrase" });
  await expect(button).toBeEnabled({ timeout: 10_000 });
  await button.click();
}

async function configurePassphrase(page: Page) {
  await page.goto("/settings/#security");
  await page.getByLabel("New local passphrase").fill(passphrase);
  await page.getByRole("button", { name: "Set passphrase and enable lock" }).click();
  await expect(page.getByRole("heading", { name: "Panam is locked" })).toBeVisible();
}

type Al1Server = Awaited<ReturnType<typeof serveAl1Export>>;

async function seedCloudOwner(
  page: Page,
  server: Al1Server,
  ownerId: string,
  epoch: string,
  label: string,
  secret: string,
) {
  const workspace = await seed(page, `fixture-${ownerId}`, label);
  const digest = server.addWorkspace(ownerId, epoch, workspace);
  await page.evaluate(
    async ({ ownerId, epoch, workspaceJson, digest, name, secret }) => {
      const repo = window.PanamBench!;
      await repo.hydrateWorkspace(ownerId, JSON.parse(workspaceJson) as Workspace, digest, {
        epoch,
        revision: 0,
      });
      const db = await repo.open(name);
      try {
        await repo.seedLegacyAppLockPassphrase(repo.unitOfWorkFor(db).ctx, secret);
      } finally {
        db.close();
      }
    },
    {
      ownerId,
      epoch,
      workspaceJson: JSON.stringify(workspace),
      digest,
      name: cloudDatabaseName(ownerId),
      secret,
    },
  );
}

async function signInAsGuest(page: Page, server: Al1Server) {
  await page.goto(server.origin + "/login/");
  const [response] = await Promise.all([
    page.waitForResponse(
      (reply) => new URL(reply.url()).pathname === "/api/auth/sign-in/anonymous",
    ),
    page.getByRole("button", { name: "Continue as guest" }).click(),
  ]);
  expect(response.status()).toBe(204);
  await expect(page).toHaveURL(/\/today\/$/);
  await waitForServiceWorker(page);
}

function isSessionResponse(response: Response) {
  const url = new URL(response.url());
  return url.pathname === "/api/session" && !url.search;
}

async function openControlledAccounts(page: Page, server: Al1Server) {
  await page.addInitScript(() => {
    performance.mark("app-lock-controller", { detail: navigator.serviceWorker.controller?.state });
  });
  const [response] = await Promise.all([
    page.waitForResponse(isSessionResponse),
    page.goto(server.origin + "/accounts/"),
  ]);
  expect(
    await page.evaluate(() =>
      performance
        .getEntriesByName("app-lock-controller")
        .some((entry) => (entry as PerformanceMark).detail === "activated"),
    ),
  ).toBe(true);
  expect(response.request().resourceType()).toBe("fetch");
  expect(response.fromServiceWorker()).toBe(false);
  expect(await response.headerValue("content-type")).toMatch(/^application\/json\b/);
  return response;
}

async function expectNoLedger(page: Page) {
  await expect(accounts(page)).toHaveCount(0);
  await expect(page.getByText(bankA, { exact: true })).toHaveCount(0);
  await expect(page.getByText(bankB, { exact: true })).toHaveCount(0);
}

async function expectCloudLocked(page: Page) {
  await expect(page.getByRole("heading", { name: "Panam is locked" })).toBeVisible();
  await expectNoLedger(page);
  await expect(page.getByRole("button", { name: "Recover app lock with Google" })).toHaveCount(0);
}

async function addPendingExpense(page: Page) {
  await injectHarness(page);
  await page.evaluate(async (name) => {
    const repo = window.PanamBench!;
    const db = await repo.open(name);
    try {
      const [account] = await db.accounts.toArray();
      if (!account) throw new Error("Missing synthetic account.");
      await repo.createTx(db, {
        accountId: account.id,
        amountMinor: 2_345,
        occurredAt: Date.UTC(2026, 0, 2),
        localDate: "2026-01-02",
        note: "AL1 pending expense",
        type: "expense",
        isSplit: false,
        isLendingRepayment: false,
        isCardPaymentSettlement: false,
      });
    } finally {
      db.close();
    }
  }, cloudDatabaseName(ownerA));
}

async function readFinancialState(page: Page, ownerId: string) {
  await injectHarness(page);
  return page.evaluate(
    async ({ name, checkpointKey, queuePrefix }) => {
      const repo = window.PanamBench!;
      const db = await repo.open(name);
      try {
        return await db.transaction(
          "r",
          [db.accounts, db.transactions, db.events, db.meta],
          async () => ({
            accounts: await db.accounts.toArray(),
            transactions: await db.transactions.toArray(),
            events: await db.events.toArray(),
            checkpoint: (await db.meta.get(checkpointKey))?.value,
            pending: await db.meta.where(":id").startsWith(queuePrefix).toArray(),
          }),
        );
      } finally {
        db.close();
      }
    },
    { name: cloudDatabaseName(ownerId), checkpointKey, queuePrefix },
  );
}

async function expectNoApiCache(page: Page) {
  const urls = await page.evaluate(async () => {
    const keys = await caches.keys();
    return (await Promise.all(keys.map(async (key) => (await caches.open(key)).keys())))
      .flat()
      .map((request) => new URL(request.url).pathname);
  });
  expect(urls).toContain("/accounts/");
  expect(urls.filter((path) => path === "/api" || path.startsWith("/api/"))).toEqual([]);
}

test.describe("SW-controlled app-lock evidence", () => {
  test("navigator.serviceWorker.controller is active on the served static export", async ({
    page,
  }) => {
    await page.goto("/today/");
    await waitForServiceWorker(page);
    const controlled = await page.evaluate(
      () => {
        const controller = navigator.serviceWorker?.controller;
        return controller ? controller.state === "activated" : false;
      },
    );
    expect(controlled).toBe(true);
  });

  test("fresh local-only installation enrolls passphrase and unlocks under SW control", async ({
    page,
  }) => {
    test.skip(process.env.NEXT_PUBLIC_PANAM_CLOUD_AUTH === "true", "Uses the standard local export.");
    await page.goto("/accounts/");
    await completeOnboarding(page);
    await waitForServiceWorker(page);
    await configurePassphrase(page);
    await expect(page.getByRole("button", { name: "Recover app lock with Google" })).toHaveCount(
      0,
    );
    await unlock(page);
    await expect(page.getByRole("button", { name: "Disable local application lock" })).toBeVisible();
    await page.goto("/accounts/");
    await expect(accounts(page)).toHaveCount(0);
    await unlock(page);
    await expect(accounts(page)).toBeVisible();
  });

  test("legacy readable passphrase migration under SW control", async ({ page }) => {
    test.skip(process.env.NEXT_PUBLIC_PANAM_CLOUD_AUTH === "true", "Uses the standard local export.");
    await loadHarness(page);
    await page.evaluate(async (passphrase) => {
      const repo = window.PanamBench!;
      const db = await repo.open("panam");
      try {
        const unit = repo.unitOfWorkFor(db);
        await repo.seedBank(db, "Local migration fixture", 123_456);
        await unit.settings.update({ onboardingCompleted: true, autoLockMinutes: 0 });
        await repo.seedLegacyAppLockPassphrase(unit.ctx, passphrase);
      } finally {
        db.close();
      }
    }, passphrase);
    await page.goto("/accounts/");
    await expect(accounts(page)).toHaveCount(0);
    await waitForServiceWorker(page);
    await unlock(page);
    await expect(accounts(page)).toBeVisible();
  });

  test("local cold launch and offline reload stay locked under SW control", async ({
    context,
    page,
  }) => {
    test.skip(
      process.env.NEXT_PUBLIC_PANAM_CLOUD_AUTH === "true",
      "Uses the standard local export.",
    );
    await loadHarness(page);
    await page.evaluate(async (passphrase) => {
      const repo = window.PanamBench!;
      const db = await repo.open("panam");
      try {
        const unit = repo.unitOfWorkFor(db);
        await repo.seedBank(db, "Reload fixture bank", 123_456);
        await unit.settings.update({ onboardingCompleted: true, autoLockMinutes: 0 });
        await repo.seedLegacyAppLockPassphrase(unit.ctx, passphrase);
      } finally {
        db.close();
      }
    }, passphrase);
    await page.goto("/accounts/");
    await expect(page.getByRole("heading", { name: "Panam is locked" })).toBeVisible();
    await waitForServiceWorker(page);
    await context.setOffline(true);
    await page.reload();
    expect(
      await page.evaluate(() => ({
        online: navigator.onLine,
        controller: navigator.serviceWorker.controller?.state,
      })),
    ).toEqual({ online: false, controller: "activated" });
    await expect(page.getByRole("heading", { name: "Panam is locked" })).toBeVisible();
    await expect(page.getByText("Reload fixture bank", { exact: true })).toHaveCount(0);
    await unlock(page);
    await expect(page.getByText("Reload fixture bank", { exact: true })).toBeVisible();
  });

  test("CL6 financial summary and export protection behind passphrase under SW control", async ({
    page,
  }) => {
    test.skip(process.env.NEXT_PUBLIC_PANAM_CLOUD_AUTH === "true", "Uses the standard local export.");
    await loadHarness(page);
    await page.evaluate(async (passphrase) => {
      const repo = window.PanamBench!;
      const db = await repo.open("panam");
      try {
        const unit = repo.unitOfWorkFor(db);
        await repo.seedBank(db, "CL6 summary bank", 123_456);
        await unit.settings.update({ onboardingCompleted: true, autoLockMinutes: 0 });
        await repo.seedLegacyAppLockPassphrase(unit.ctx, passphrase);
      } finally {
        db.close();
      }
    }, passphrase);
    await page.goto("/accounts/");
    await waitForServiceWorker(page);
    await expect(page.getByRole("heading", { name: "Panam is locked" })).toBeVisible();
    // Locked: no financial content reachable.
    await expect(page.getByText("CL6 summary bank", { exact: true })).toHaveCount(0);
    await unlock(page);
    await expect(page.getByText("CL6 summary bank", { exact: true })).toBeVisible();
    expect(
      await page.evaluate(() => document.body.textContent!.includes("local.appLockEnrollment")),
    ).toBe(false);
  });

  test("passphrase fallback when no device enrollment under SW control", async ({ page }) => {
    test.skip(process.env.NEXT_PUBLIC_PANAM_CLOUD_AUTH === "true", "Uses the standard local export.");
    await loadHarness(page);
    await page.evaluate(async (passphrase) => {
      const repo = window.PanamBench!;
      const db = await repo.open("panam");
      try {
        const unit = repo.unitOfWorkFor(db);
        await repo.seedBank(db, "Passphrase fallback bank", 123_456);
        await unit.settings.update({ onboardingCompleted: true, autoLockMinutes: 0 });
        await repo.seedLegacyAppLockPassphrase(unit.ctx, passphrase);
      } finally {
        db.close();
      }
    }, passphrase);
    await page.goto("/accounts/");
    await expect(page.getByRole("heading", { name: "Panam is locked" })).toBeVisible();
    await waitForServiceWorker(page);
    await expect(page.getByRole("button", { name: "Unlock with device authentication" })).toHaveCount(
      0,
    );
    await unlock(page);
    await expect(page.getByText("Passphrase fallback bank", { exact: true })).toBeVisible();
  });

  test("ambiguous enrollment remains locked under SW control", async ({ page }) => {
    test.skip(process.env.NEXT_PUBLIC_PANAM_CLOUD_AUTH === "true", "Uses the standard local export.");
    await loadHarness(page);
    await seed(page, "panam", "AL1 ambiguous original bank");
    await page.evaluate(async () => {
      const db = await window.PanamBench!.open("panam");
      try {
        await db.meta.delete("local.appLockEnrollment");
      } finally {
        db.close();
      }
    });
    await page.goto("/accounts/");
    await expect(
      page.getByRole("alert").filter({ hasText: "Legacy device authentication cannot unlock it" }),
    ).toBeVisible();
    await waitForServiceWorker(page);
    await expect(page.getByRole("button", { name: /authenticator|export/i })).toHaveCount(0);
  });

  test("damaged enrollment remains locked under SW control", async ({ page }) => {
    test.skip(process.env.NEXT_PUBLIC_PANAM_CLOUD_AUTH === "true", "Uses the standard local export.");
    await loadHarness(page);
    await page.evaluate(async (passphrase) => {
      const repo = window.PanamBench!;
      const db = await repo.open("panam");
      try {
        const unit = repo.unitOfWorkFor(db);
        await repo.seedBank(db, "Damaged fixture bank", 123_456);
        await unit.settings.update({ onboardingCompleted: true, autoLockMinutes: 0 });
        await repo.seedLegacyAppLockPassphrase(unit.ctx, passphrase);
      } finally {
        db.close();
      }
    }, passphrase);
    await loadHarness(page);
    await page.evaluate(async () => {
      const repo = window.PanamBench!;
      const db = await repo.open("panam");
      try {
        const record = await db.secrets.where("kind").equals("appLock").first();
        if (!record) throw new Error("Missing synthetic lock record.");
        const ciphertext = record.ciphertext.slice(0);
        new Uint8Array(ciphertext).fill(0);
        await db.secrets.put({ ...record, ciphertext });
      } finally {
        db.close();
      }
    });
    await page.goto("/accounts/");
    await waitForServiceWorker(page);
    await expect(page.getByRole("heading", { name: "Workspace is locked" })).toBeVisible();
    await expect(
      page.getByRole("alert").filter({ hasText: "The saved passphrase record is damaged" }),
    ).toBeVisible();
    await expect(page.getByLabel("App lock passphrase")).toHaveCount(0);
  });

  test.describe("cloud export under SW control", () => {
    test.skip(
      process.env.NEXT_PUBLIC_PANAM_CLOUD_AUTH !== "true",
      "Uses the cloud-enabled export.",
    );

    test("authenticates controlled cold launches, preserves locked offline access and isolates owners", async ({
      browserName,
      playwright,
    }, info) => {
      test.setTimeout(60_000);
      const server = await serveAl1Export(ownerA);
      const launch = (offline = false) =>
        playwright[browserName].launchPersistentContext(info.outputPath("profile"), {
          ...devices[browserName === "webkit" ? "iPhone 13" : "Desktop Chrome"],
          baseURL: server.origin,
          offline,
          serviceWorkers: "allow",
        });
      let context = await launch();
      try {
        const setup = context.pages()[0]!;
        await loadHarness(setup, server.origin);
        await seedCloudOwner(setup, server, ownerA, epochA, bankA, cloudPassphrase);
        await seedCloudOwner(setup, server, ownerB, epochB, bankB, otherPassphrase);
        await signInAsGuest(setup, server);

        let page = await context.newPage();
        const start = server.requests.length;
        const session = await openControlledAccounts(page, server);
        expect(session.status()).toBe(200);
        expect(await session.json()).toEqual(server.sessionFor(ownerA));
        expect(server.requests.slice(start)).toContainEqual({
          path: "/api/session",
          method: "GET",
          destination: "empty",
          owner: ownerA,
        });
        await expectCloudLocked(page);
        expect(
          await page.evaluate(
            (key) => JSON.parse(localStorage.getItem(key) ?? "null"),
            offlineOwnerKey,
          ),
        ).toEqual(server.sessionFor(ownerA));
        const offlineOwner = (await context.cookies()).find(
          ({ name }) => name === "panam_offline_owner",
        );
        expect(offlineOwner?.value).toBe(ownerA);
        await setup.close();
        const [pull] = await Promise.all([
          page.waitForResponse((reply) => new URL(reply.url()).pathname === "/api/sync/pull"),
          unlock(page, cloudPassphrase),
        ]);
        expect(pull.status()).toBe(200);
        expect(pull.fromServiceWorker()).toBe(false);
        expect(await pull.headerValue("content-type")).toMatch(/^application\/json\b/);
        expect(await pull.json()).toEqual({ epoch: epochA, commits: [], more: false });
        await expect(page.getByText(bankA, { exact: true })).toBeVisible();
        await expect(page.getByText(bankB, { exact: true })).toHaveCount(0);
        await addPendingExpense(page);
        await expect.poll(() => server.pushes.map(({ status }) => status)).toContain(503);
        const beforeA = await readFinancialState(page, ownerA);
        const beforeB = await readFinancialState(page, ownerB);
        expect(beforeA.accounts).toMatchObject([{ name: bankA, balanceMinor: 121_111 }]);
        expect(beforeA.transactions).toMatchObject([
          {
            note: "AL1 pending expense",
            amountMinor: 2_345,
            accountId: beforeA.accounts[0]!.id,
          },
        ]);
        expect(beforeA.events).toHaveLength(1);
        expect(beforeA.checkpoint).toEqual({ epoch: epochA, revision: 0 });
        expect(beforeA.pending).toHaveLength(1);
        expect(beforeB.accounts).toMatchObject([{ name: bankB, balanceMinor: 123_456 }]);
        expect(beforeB.pending).toEqual([]);
        await expectNoApiCache(page);

        // A socket-level failure also permits the established offline owner while
        // the browser still reports itself online.
        server.setOffline(true);
        expect((await page.reload())?.ok()).toBe(true);
        expect(await page.evaluate(() => navigator.onLine)).toBe(true);
        await expectCloudLocked(page);

        // Reopen the same profile in a new browser process with the origin unreachable.
        await context.close();
        context = await launch(true);
        page = context.pages()[0]!;
        expect((await page.goto("/accounts/"))?.ok()).toBe(true);
        expect(
          await page.evaluate(async () => ({
            online: navigator.onLine,
            controller: navigator.serviceWorker.controller?.state,
            reachable: await Promise.all(
              ["/sw-precache.json", "/api/session", "/api/workspace", "/api/sync/pull"].map(
                (path) =>
                  fetch(path, { cache: "no-store" }).then(
                    () => true,
                    () => false,
                  ),
              ),
            ),
          })),
        ).toEqual({
          online: false,
          controller: "activated",
          reachable: [false, false, false, false],
        });
        await expectCloudLocked(page);
        await unlock(page, cloudPassphrase);
        await expect(page.getByText(bankA, { exact: true })).toBeVisible();
        expect(await readFinancialState(page, ownerA)).toEqual(beforeA);

        // Reconnection revalidates the owner without unlocking the workspace.
        await page.reload();
        await expectCloudLocked(page);
        const [reconnected] = await Promise.all([
          page.waitForResponse(isSessionResponse),
          (async () => {
            server.setOffline(false);
            await context.setOffline(false);
          })(),
        ]);
        expect(reconnected.status()).toBe(200);
        expect(await reconnected.json()).toEqual(server.sessionFor(ownerA));
        await expectCloudLocked(page);
        const pushes = server.pushes.length;
        await unlock(page, cloudPassphrase);
        await expect(page.getByText(bankA, { exact: true })).toBeVisible();
        await expect.poll(() => server.pushes.length).toBeGreaterThan(pushes);
        expect(server.pushes.every((attempt) => attempt.status === 503)).toBe(true);
        expect(new Set(server.pushes.map((attempt) => attempt.body)).size).toBe(1);

        // Change the fixture's HTTP session while the prior owner's offline marker still exists.
        server.signInNextAs(ownerB);
        expect((await context.request.post("/api/auth/sign-out")).status()).toBe(204);
        expect((await context.request.post("/api/auth/sign-in/anonymous")).status()).toBe(204);
        const switched = await openControlledAccounts(page, server);
        expect(await switched.json()).toEqual(server.sessionFor(ownerB));
        expect(switched.status()).toBe(200);
        await expectCloudLocked(page);
        await unlock(page, otherPassphrase);
        await expect(page.getByText(bankB, { exact: true })).toBeVisible();
        await expect(page.getByText(bankA, { exact: true })).toHaveCount(0);
        expect(await readFinancialState(page, ownerA)).toEqual(beforeA);
        expect(await readFinancialState(page, ownerB)).toEqual(beforeB);
        await expectNoApiCache(page);
      } finally {
        await context.close();
        await server.close();
      }
    });

    for (const [mode, status] of [
      ["invalid", 200],
      ["expired", 200],
      ["unauthorized", 401],
      ["unavailable", 503],
    ] as const) {
      test(`fails closed for an online session in the ${mode} state`, async ({
        context,
        page: setup,
      }) => {
        const server = await serveAl1Export(ownerA);
        try {
          await loadHarness(setup, server.origin);
          await seedCloudOwner(setup, server, ownerA, epochA, bankA, cloudPassphrase);
          await signInAsGuest(setup, server);
          await expectCloudLocked(setup);
          const before = await readFinancialState(setup, ownerA);
          await setup.close();

          server.setSessionMode(mode);
          const page = await context.newPage();
          const session = await openControlledAccounts(page, server);
          expect(session.status()).toBe(status);
          const id = await session.headerValue("x-panam-fixture-reply");
          expect(id).toMatch(/^\d+$/);
          const body = server.sessionBodies.get(id!);
          if (mode === "invalid")
            expect(body).toEqual({ ...server.sessionFor(ownerA), guest: "invalid" });
          else if (mode === "expired")
            expect(body).toEqual({
              ...server.sessionFor(ownerA),
              expiresAt: server.sessionFor(ownerA).expiresAt - 7_200_000,
            });
          else
            expect(body).toEqual({
              error: mode === "unauthorized" ? "Sign in required." : "Unavailable.",
            });

          if (mode === "expired" || mode === "unauthorized") {
            await expect(page).toHaveURL(/\/login\/$/);
            expect(
              await page.evaluate((key) => localStorage.getItem(key), offlineOwnerKey),
            ).toBeNull();
            server.setOffline(true);
            await context.setOffline(true);
            await page.goto(server.origin + "/accounts/");
            await expect(page.getByRole("main").getByRole("alert")).toHaveText(
              "Connect to the internet to verify your session.",
            );
          } else {
            await expect(page.getByRole("main").getByRole("alert")).toHaveText(
              "Could not verify your session. Try again.",
            );
          }
          await expectNoLedger(page);
          await expect(page.getByLabel("App lock passphrase")).toHaveCount(0);
          expect(await readFinancialState(page, ownerA)).toEqual(before);
          await expectNoApiCache(page);
        } finally {
          await server.close();
        }
      });
    }
  });
});
