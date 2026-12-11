import {
  chromium,
  devices,
  expect,
  test,
  webkit,
  type BrowserContext,
  type Page,
  type TestInfo,
} from "@playwright/test";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  makeUpdatedExport,
  readManifest,
  serveCr3Export,
  startCr3Database,
  type Cr3Server,
} from "../e2e-pw/cr3-server";
import {
  cloudDatabaseName,
  checkpointKey,
  queuePrefix,
  type QueuedCommand,
} from "../src/data/repositories/sync-outbox";
import type { Checkpoint } from "../src/data/cloud/sync";
import { validateWorkspace } from "../src/data/cloud/workspace";
import { completeOnboarding, expectShellCaches, waitForServiceWorker } from "./helpers";

const bank = "CR3 synthetic bank";
const onlineNote = "CR3 online expense";
const offlineNote = "CR3 offline expense";

async function launchProfile(info: TestInfo, server: Cr3Server, offline = false) {
  const mobile = info.project.name === "mobile-safari";
  const browserType = mobile ? webkit : chromium;
  const context = await browserType.launchPersistentContext(info.outputPath("profile"), {
    ...(mobile ? devices["iPhone 13"] : devices["Desktop Chrome"]),
    baseURL: server.origin,
    offline,
    serviceWorkers: "allow",
  });
  context.setDefaultTimeout(12_000);
  const page = context.pages()[0] ?? (await context.newPage());
  expect(page.url()).toBe("about:blank");
  return { context, page };
}

async function closeBrowser(context: BrowserContext) {
  const browser = context.browser();
  if (!browser) throw new Error("The persistent context has no browser connection.");
  const disconnected = new Promise<void>((done) => browser.once("disconnected", () => done()));
  await Promise.all([disconnected, context.close()]);
  expect(browser.isConnected()).toBe(false);
}

async function offlineState(server: Cr3Server, context: BrowserContext, offline: boolean) {
  server.setOffline(offline);
  await context.setOffline(offline);
}

async function expectColdOfflinePage(page: Page, path: string) {
  expect((await page.goto(path))?.ok()).toBe(true);
  expect(
    await page.evaluate(async () => ({
      online: navigator.onLine,
      worker: navigator.serviceWorker.controller?.state,
      networkReached: await fetch("/sw-precache.json", { cache: "no-store" }).then(
        () => true,
        () => false,
      ),
    })),
  ).toEqual({ online: false, worker: "activated", networkReached: false });
}

async function addAccount(page: Page, name = bank) {
  await page.goto("/accounts/new/");
  await page.getByLabel("Account name").fill(name);
  await page.getByLabel("Opening balance").fill("1000.00");
  await page.getByRole("button", { name: "Add account", exact: true }).click();
  await expect(page).toHaveURL(/\/accounts\/$/);
  await expect(page.getByText(name, { exact: true })).toBeVisible();
}

async function addExpense(page: Page, note: string, rupees: string) {
  await page.goto("/flow/new/");
  await page.getByLabel(/^Amount/).fill(rupees);
  await page.getByLabel(/^Account\b/).click();
  await page.getByRole("button", { name: new RegExp(bank) }).click();
  await page.getByLabel(/^Category\b/).click();
  await page.getByRole("button", { name: "Meal", exact: true }).click();
  await page.getByLabel("Description").fill(note);
  await page.locator("form").getByRole("button", { name: "Add transaction", exact: true }).click();
  await expect(page).toHaveURL(/\/flow\/$/);
  await expect(page.getByText(note, { exact: true })).toBeVisible();
}

async function loadHarness(page: Page) {
  if (!(await page.evaluate(() => Boolean(window.PanamBench)))) {
    await page.addScriptTag({
      type: "module",
      content: await readFile("e2e-pw/harness-dist/persistence-harness.mjs", "utf8"),
    });
    await page.waitForFunction(() => Boolean(window.PanamBench));
  }
}

async function readLedger(page: Page, name: string) {
  await loadHarness(page);
  return page.evaluate(
    async ({ name, checkpointKey, queuePrefix }) => {
      const harness = window.PanamBench!;
      const db = await harness.open(name);
      try {
        return await db.transaction("r", [db.accounts, db.transactions, db.meta], async () => ({
          accounts: (await db.accounts.toArray()).map(({ id, name, balanceMinor }) => ({
            id,
            name,
            balanceMinor,
          })),
          transactions: (await db.transactions.toArray()).map(
            ({ id, note, accountId, amountMinor }) => ({ id, note, accountId, amountMinor }),
          ),
          checkpoint: (await db.meta.get(checkpointKey))?.value as Checkpoint | undefined,
          pending: (await db.meta.where(":id").startsWith(queuePrefix).toArray()).map(
            (row) => row.value as QueuedCommand,
          ),
        }));
      } finally {
        db.close();
      }
    },
    { name, checkpointKey, queuePrefix },
  );
}

type Ledger = Awaited<ReturnType<typeof readLedger>>;

function expectLedger(ledger: Ledger, afterOfflineWrite: boolean) {
  expect(ledger.accounts).toEqual([
    { id: expect.any(String), name: bank, balanceMinor: afterOfflineWrite ? 92_500 : 95_000 },
  ]);
  const expenses = [
    {
      id: expect.any(String),
      note: onlineNote,
      amountMinor: 5_000,
      accountId: ledger.accounts[0]!.id,
    },
  ];
  if (afterOfflineWrite)
    expenses.push({
      id: expect.any(String),
      note: offlineNote,
      amountMinor: 2_500,
      accountId: ledger.accounts[0]!.id,
    });
  expect(ledger.transactions).toHaveLength(expenses.length);
  expect(ledger.transactions).toEqual(expect.arrayContaining(expenses));
}

async function signInGuest(page: Page) {
  if (new URL(page.url()).pathname !== "/login/") await page.goto("/login/");
  await page.getByRole("button", { name: "Continue as guest" }).click();
  await expect(page).toHaveURL(/\/today\/$/);
  const claim = page.getByRole("button", { name: "Use this device’s workspace" });
  await expect(
    claim.or(page.getByRole("heading", { name: "Overview", exact: true, level: 1 })),
  ).toBeVisible();
  if (await claim.isVisible()) await claim.click();
  await expect(
    page.getByRole("heading", { name: "Overview", exact: true, level: 1 }),
  ).toBeVisible();
  return signedInOwner(page);
}

async function signedInOwner(page: Page) {
  const session = await page.request.get("/api/session");
  expect(session.ok()).toBe(true);
  return ((await session.json()) as { ownerId: string }).ownerId;
}

async function publishAndOpenCopy(page: Page) {
  await page.goto("/backup/");
  await page.getByRole("button", { name: "Review migration" }).click();
  await page.getByRole("button", { name: "Confirm migration" }).click();
  await expect(page.getByText(/Cloud workspace saved and verified/)).toBeVisible();
  await page.getByRole("button", { name: "Open cloud copy" }).click();
  await page.getByRole("button", { name: "Continue with cloud workspace" }).click();
  await expect(page.getByRole("button", { name: "Return to original workspace" })).toBeVisible();
}

async function assertWorkspaceLocked(page: Page) {
  await expect(
    page.getByRole("alert").filter({ hasText: "Connect to the internet to verify your session." }),
  ).toBeVisible();
  await expect(page.getByRole("heading", { name: "Accounts", exact: true, level: 1 })).toHaveCount(
    0,
  );
  await expect(page.getByText(bank, { exact: true })).toHaveCount(0);
  await expect(page.getByText(offlineNote, { exact: true })).toHaveCount(0);
}

test("local ledger and shell survive a cold offline browser-process restart", async ({}, info) => {
  test.setTimeout(90_000);
  const server = await serveCr3Export("out");
  let run: Awaited<ReturnType<typeof launchProfile>> | undefined;
  try {
    run = await launchProfile(info, server);
    await completeOnboarding(run.page);
    await waitForServiceWorker(run.page);
    await expectShellCaches(run.page, (await readManifest("out")).version);
    await addAccount(run.page);
    await addExpense(run.page, onlineNote, "50");
    expectLedger(await readLedger(run.page, "panam"), false);
    await offlineState(server, run.context, true);
    await addExpense(run.page, offlineNote, "25");
    const before = await readLedger(run.page, "panam");
    expectLedger(before, true);

    await closeBrowser(run.context);
    run = await launchProfile(info, server, true);
    await expectColdOfflinePage(run.page, "/accounts/");
    await expect(run.page.getByText(bank, { exact: true })).toBeVisible();
    expect(await readLedger(run.page, "panam")).toEqual(before);
    await run.page.goto("/flow/");
    await expect(run.page.getByText(offlineNote, { exact: true })).toHaveCount(1);
  } finally {
    await run?.context.close();
    await server.close();
  }
});

test("cloud replica, queue, shell upgrade, lost acknowledgement and owner isolation", async ({}, info) => {
  const exportDir = process.env.PANAM_CR3_CLOUD_EXPORT;
  const postgresBin = process.env.PANAM_CR3_PG_BIN;
  test.skip(!exportDir || !postgresBin, "Set both CR3 cloud export and local PostgreSQL paths.");
  test.setTimeout(150_000);

  const cloudExport = resolve(exportDir!);
  const updatedExport = await makeUpdatedExport(cloudExport, info.outputPath("update"));
  const previous = await readManifest(cloudExport);
  const updated = await readManifest(updatedExport);
  expect(updated.version).not.toBe(previous.version);
  const server = await serveCr3Export(cloudExport);
  let pg: Awaited<ReturnType<typeof startCr3Database>> | undefined;
  let run: Awaited<ReturnType<typeof launchProfile>> | undefined;
  try {
    pg = await startCr3Database(info.outputPath("db"), postgresBin!, server.origin);
    server.installApi(pg.api);
    run = await launchProfile(info, server);
    // A fresh empty profile would bootstrap straight to cloud. Seed an existing original
    // so the published copy starts at revision zero with the same financial baseline.
    await run.page.goto("/offline.html");
    await loadHarness(run.page);
    await run.page.evaluate(async (name) => {
      const harness = window.PanamBench!;
      const db = await harness.open("panam");
      try {
        await harness.seedBank(db, name);
      } finally {
        db.close();
      }
    }, bank);
    const owner = await signInGuest(run.page);
    const authHeaders = { origin: server.origin };
    const issued = await run.page.request.post("/api/guest/recovery-code", {
      headers: authHeaders,
    });
    expect(issued.status()).toBe(200);
    const { code: recoveryCode } = (await issued.json()) as { code: string };
    await waitForServiceWorker(run.page);
    await addExpense(run.page, onlineNote, "50");
    await publishAndOpenCopy(run.page);
    await expectShellCaches(run.page, previous.version);
    const name = cloudDatabaseName(owner);
    const baseline = await readLedger(run.page, name);
    expectLedger(baseline, false);
    expect(baseline.checkpoint?.revision).toBe(0);
    expect(baseline.pending).toEqual([]);

    await offlineState(server, run.context, true);
    await addExpense(run.page, offlineNote, "25");
    const queued = await readLedger(run.page, name);
    expectLedger(queued, true);
    expect(queued.pending).toHaveLength(1);
    expect(queued.pending[0]?.changes.map(({ store }) => store).sort()).toEqual([
      "accounts",
      "transactions",
    ]);

    await closeBrowser(run.context);
    run = await launchProfile(info, server, true);
    const { page, context } = run;
    await expectColdOfflinePage(page, "/accounts/");
    await expect(page.getByText(bank, { exact: true })).toBeVisible();
    expect(await readLedger(page, name)).toEqual(queued);
    expect((await page.reload())?.ok()).toBe(true);
    await expect(page.getByText(bank, { exact: true })).toBeVisible();
    expect(await page.evaluate(() => navigator.serviceWorker.controller?.state)).toBe("activated");
    expect(await readLedger(page, name)).toEqual(queued);

    // Let the worker update while the synthetic transport delays financial replay.
    server.setPushMode("hold");
    server.serveUpdate(updatedExport);
    await offlineState(server, context, false);
    const updatedNavigation = page.waitForEvent("framenavigated", {
      predicate: (frame) => frame === page.mainFrame(),
    });
    await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.getRegistration();
      void registration?.update().catch(() => undefined);
    });
    await updatedNavigation;
    await page.waitForLoadState("load");
    await expectShellCaches(page, updated.version);
    await expect
      .poll(() => page.evaluate(() => caches.keys()))
      .toEqual([`${updated.version}-shell`, `${updated.version}-assets`]);
    await offlineState(server, context, true);
    await expectColdOfflinePage(page, "/today/");
    await expect(page.locator('meta[name="panam-cr3-shell"]')).toHaveAttribute(
      "content",
      "updated",
    );
    await expect(
      page.getByRole("heading", { name: "Overview", exact: true, level: 1 }),
    ).toBeVisible();
    const afterUpdate = await readLedger(page, name);
    // A held push can persist its base before the request, leaving the command otherwise intact.
    expect(afterUpdate).toEqual({
      ...queued,
      pending: queued.pending.map((command) =>
        afterUpdate.pending[0]?.base ? { ...command, base: queued.checkpoint } : command,
      ),
    });
    expect(server.pushes).toHaveLength(0);
    expect(
      await page.evaluate(async () => {
        const entries = await Promise.all(
          (await caches.keys()).map(async (key) => (await caches.open(key)).keys()),
        );
        return entries.flat().filter((entry) => new URL(entry.url).pathname.startsWith("/api/"))
          .length;
      }),
    ).toBe(0);

    await pg.expireSession(owner);
    await page.evaluate(() => {
      const key = "panam.cloud.offline-owner";
      const marker = JSON.parse(localStorage.getItem(key)!);
      localStorage.setItem(key, JSON.stringify({ ...marker, expiresAt: Date.now() }));
    });
    await expectColdOfflinePage(page, "/accounts/");
    await assertWorkspaceLocked(page);
    expect(await readLedger(page, name)).toEqual(afterUpdate);

    server.setPushMode("normal");
    await offlineState(server, context, false);
    expect((await page.request.get("/api/session")).status()).toBe(401);
    await expect(page).toHaveURL(/\/login\/$/);
    expect(server.pushes).toHaveLength(0);

    // Exercise the real outbox even when the gate now prevents the scheduler from running.
    async function attemptReplay(requestedOwner: string) {
      await loadHarness(page);
      return page.evaluate(
        async ({ name, requestedOwner }) => {
          const harness = window.PanamBench!;
          const db = await harness.open(name);
          try {
            return await harness.syncWorkspace(
              harness.unitOfWorkFor(db).ctx,
              requestedOwner,
              new AbortController().signal,
            );
          } finally {
            db.close();
          }
        },
        { name, requestedOwner },
      );
    }
    expect(await attemptReplay(owner)).toBe("session");
    expect(server.pushes.map(({ status }) => status)).toEqual([401]);
    const retained = await readLedger(page, name);
    expect(retained).toEqual({
      ...queued,
      pending: queued.pending.map((command) => ({ ...command, base: queued.checkpoint })),
    });

    // The server row expired while the browser still had its cookie.
    expect(
      (
        await page.request.post("/api/auth/sign-in/anonymous", { headers: authHeaders, data: {} })
      ).status(),
    ).toBe(409);
    expect((await page.request.post("/api/auth/sign-out", { headers: authHeaders })).status()).toBe(
      204,
    );
    expect(
      (
        await page.request.post("/api/auth/sign-in/anonymous", { headers: authHeaders, data: {} })
      ).status(),
    ).toBe(204);
    const unrelatedOwner = await signedInOwner(page);
    expect(unrelatedOwner).not.toBe(owner);
    expect((await page.request.get("/api/workspace")).status()).toBe(404);
    expect(await attemptReplay(unrelatedOwner)).toBe("session");
    expect(server.pushes).toHaveLength(1);
    expect(await attemptReplay(owner)).toBe("session");
    expect(server.pushes.map(({ status }) => status)).toEqual([401, 409]);
    expect(await readLedger(page, name)).toEqual(retained);

    expect((await page.request.post("/api/auth/sign-out", { headers: authHeaders })).status()).toBe(
      204,
    );
    expect(
      (
        await page.request.post("/api/auth/sign-in/anonymous", { headers: authHeaders, data: {} })
      ).status(),
    ).toBe(204);
    expect(
      (
        await page.request.post("/api/guest/recover", {
          headers: authHeaders,
          data: { code: recoveryCode },
        })
      ).status(),
    ).toBe(200);
    expect(await (await page.request.get("/api/session")).json()).toMatchObject({ ownerId: owner });
    const beforeReplay = server.pushes.length;
    server.setPushMode("lose-once");
    await page.goto("/accounts/");
    await expect.poll(() => server.pushes.length - beforeReplay).toBeGreaterThanOrEqual(2);
    const [first, second] = server.pushes.slice(beforeReplay);
    expect(first?.status).toBe(200);
    expect(second?.status).toBe(200);
    expect(first?.body).toBe(second?.body);
    expect(first?.body).toBe(server.pushes[0]?.body);
    expect(JSON.parse(first!.body).id).toBe(queued.pending[0]?.id);
    await expect.poll(async () => (await readLedger(page, name)).pending).toEqual([]);
    const synced = await readLedger(page, name);
    expect(synced).toEqual({
      ...queued,
      pending: [],
      checkpoint: { ...queued.checkpoint, revision: 1 },
    });
    const cloud = await page.request.get("/api/workspace");
    expect(cloud.ok()).toBe(true);
    const { checkpoint, workspace } = await cloud.json();
    expect(checkpoint).toEqual(synced.checkpoint);
    const { accounts, transactions } = validateWorkspace(workspace).backup;
    expect(accounts).toMatchObject(synced.accounts);
    expect(transactions).toHaveLength(2);
    expect(transactions).toEqual(
      expect.arrayContaining(
        synced.transactions.map((transaction) => expect.objectContaining(transaction)),
      ),
    );

    await page.goto("/profile/");
    await page.getByRole("button", { name: "Sign out", exact: true }).click();
    await expect(page).toHaveURL(/\/login\/$/);
    await expect(page.getByRole("button", { name: "Continue as guest" })).toBeVisible();
    expect((await page.request.get("/api/session")).status()).toBe(401);
    await offlineState(server, context, true);
    await closeBrowser(context);
    run = await launchProfile(info, server, true);
    await expectColdOfflinePage(run.page, "/accounts/");
    await assertWorkspaceLocked(run.page);
    await run.page.reload();
    await assertWorkspaceLocked(run.page);
    await run.page.goto(`/flow/detail/?id=${synced.transactions[0]!.id}`);
    await assertWorkspaceLocked(run.page);
    expect(await readLedger(run.page, name)).toEqual(synced);

    await offlineState(server, run.context, false);
    await expect(run.page).toHaveURL(/\/login\/$/);
    const otherOwner = await signInGuest(run.page);
    expect(otherOwner).not.toBe(owner);
    const otherWorkspace = await run.page.request.get("/api/workspace");
    expect(otherWorkspace.ok()).toBe(true);
    expect(validateWorkspace((await otherWorkspace.json()).workspace).backup.accounts).toEqual([]);
    expect(
      (
        await run.page.request.get(`/api/sync/pull?epoch=${synced.checkpoint!.epoch}&after=0`, {
          headers: { "x-panam-workspace-owner": owner },
        })
      ).status(),
    ).toBe(409);

    const otherBank = "CR3 second owner bank";
    await addAccount(run.page, otherBank);
    await offlineState(server, run.context, true);
    await expectColdOfflinePage(run.page, "/accounts/");
    await expect(run.page.getByText(otherBank, { exact: true })).toBeVisible();
    await expect(run.page.getByText(bank, { exact: true })).toHaveCount(0);
    const other = await readLedger(run.page, cloudDatabaseName(otherOwner));
    expect(other.accounts).toMatchObject([{ name: otherBank, balanceMinor: 100_000 }]);
    expect(other.transactions).toEqual([]);
    await run.page.goto(`/flow/detail/?id=${synced.transactions[0]!.id}`);
    await expect(run.page.getByText("Record not found")).toBeVisible();
    await expect(run.page.getByText(onlineNote, { exact: true })).toHaveCount(0);
  } finally {
    try {
      await run?.context.close();
      await server.close();
    } finally {
      await pg?.stop();
    }
  }
});

test("offline logout locks both tabs and preserves pending work through A to B to A", async ({}, info) => {
  const exportDir = process.env.PANAM_CR3_CLOUD_EXPORT;
  const postgresBin = process.env.PANAM_CR3_PG_BIN;
  test.skip(!exportDir || !postgresBin, "Requires a cloud export and local PostgreSQL.");
  test.setTimeout(120_000);
  const server = await serveCr3Export(exportDir!);
  let pg: Awaited<ReturnType<typeof startCr3Database>> | undefined;
  let run: Awaited<ReturnType<typeof launchProfile>> | undefined;
  try {
    pg = await startCr3Database(info.outputPath("db"), postgresBin!, server.origin);
    server.installApi(pg.api);
    run = await launchProfile(info, server);
    const { page, context } = run;
    await page.goto("/offline.html");
    await loadHarness(page);
    await page.evaluate(async (name) => {
      const harness = window.PanamBench!;
      const db = await harness.open("panam");
      try {
        await harness.seedBank(db, name);
      } finally {
        db.close();
      }
    }, bank);
    const owner = await signInGuest(page);
    const issued = await page.request.post("/api/guest/recovery-code", {
      headers: { origin: server.origin },
    });
    expect(issued.status()).toBe(200);
    const { code } = (await issued.json()) as { code: string };
    await waitForServiceWorker(page);
    await addExpense(page, onlineNote, "50");
    await publishAndOpenCopy(page);
    const original = await readLedger(page, "panam");
    const name = cloudDatabaseName(owner);
    const otherTab = await context.newPage();
    await otherTab.goto("/accounts/");
    await expect(otherTab.getByText(bank, { exact: true })).toBeVisible();
    await offlineState(server, context, true);
    await addExpense(page, offlineNote, "25");
    const queued = await readLedger(page, name);
    expectLedger(queued, true);
    expect(queued.pending).toHaveLength(1);
    expect(queued.checkpoint?.revision).toBe(0);
    await expectColdOfflinePage(page, "/profile/");
    await page.getByRole("button", { name: "Sign out", exact: true }).click();
    await expect(page.getByText(/Server sign-out is unconfirmed/)).toBeVisible();
    await assertWorkspaceLocked(otherTab);
    await page.goBack();
    await expect(page.getByText(offlineNote, { exact: true })).toHaveCount(0);
    await closeBrowser(context);

    run = await launchProfile(info, server, true);
    const cold = run.page;
    await expectColdOfflinePage(cold, "/accounts/");
    await assertWorkspaceLocked(cold);
    await cold.reload();
    await assertWorkspaceLocked(cold);
    await cold.goto(`/flow/detail/?id=${queued.transactions[0]!.id}`);
    await assertWorkspaceLocked(cold);
    expect(await readLedger(cold, name)).toEqual(queued);
    expect(await readLedger(cold, "panam")).toEqual(original);

    await offlineState(server, run.context, false);
    await expect(cold).toHaveURL(/\/login\/$/);
    await expect(cold.getByText(/Server sign-out is unconfirmed/)).toBeVisible();
    expect(await signedInOwner(cold)).toBe(owner);
    expect(server.pushes).toHaveLength(0);
    await cold.getByRole("button", { name: "Finish signing out" }).click();
    const guest = cold.getByRole("button", { name: "Continue as guest" });
    await expect(guest).toBeVisible();
    expect((await cold.request.get("/api/session")).status()).toBe(401);

    async function recover(recoveryCode: string) {
      const recovery = cold.getByLabel("Recovery code");
      if (!(await recovery.isVisible()))
        await cold.getByRole("button", { name: "Recover a guest account" }).click();
      await recovery.fill(recoveryCode);
      await cold.getByRole("button", { name: "Recover account", exact: true }).click();
    }
    await recover("x".repeat(43));
    await expect(cold.getByRole("alert")).toBeVisible();
    await expect(cold).toHaveURL(/\/login\/$/);
    expect((await cold.request.get("/api/session")).status()).toBe(401);
    expect(server.pushes).toHaveLength(0);

    const ownerB = await signInGuest(cold);
    expect(ownerB).not.toBe(owner);
    await addAccount(cold, "CL8 second owner bank");
    await expect(cold.getByText(bank, { exact: true })).toHaveCount(0);
    const bName = cloudDatabaseName(ownerB);
    await expect.poll(async () => (await readLedger(cold, bName)).pending).toEqual([]);
    expect(await readLedger(cold, name)).toEqual(queued);
    expect(await readLedger(cold, "panam")).toEqual(original);
    expect(server.pushes.map(({ body }) => JSON.parse(body).id)).not.toContain(
      queued.pending[0]?.id,
    );

    await cold.goto("/profile/");
    await expect(cold.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
    const { held, release } = server.holdPushes();
    await loadHarness(cold);
    await cold.evaluate(async (cache) => {
      const harness = window.PanamBench!;
      const db = await harness.open(cache);
      try {
        await harness.seedBank(db, "CL8 pending bank", 12_345);
      } finally {
        db.close();
      }
    }, bName);
    await expect.poll(() => held.started).toBeGreaterThan(0);
    const bLedger = await readLedger(cold, bName);
    expect(bLedger.pending).toHaveLength(1);
    expect(held.disconnected).toBe(0);
    await cold.getByRole("button", { name: "Sign out", exact: true }).click();
    await expect(guest).toBeVisible();
    await expect.poll(() => held.disconnected).toBe(held.started);
    release();
    const beforeReplay = server.pushes.length;
    await recover(code);
    const open = cold.getByRole("button", { name: "Continue to Panam" });
    await expect(open).toBeVisible();
    expect(await signedInOwner(cold)).toBe(owner);
    expect(server.pushes).toHaveLength(beforeReplay);
    await open.click();
    await expect(cold).toHaveURL(/\/today\/$/);
    await expect(
      cold.getByRole("heading", { name: "Overview", exact: true, level: 1 }),
    ).toBeVisible();
    await cold.goto("/accounts/");
    await expect(cold.getByText(bank, { exact: true })).toBeVisible();
    await expect(cold.getByText("CL8 second owner bank", { exact: true })).toHaveCount(0);
    await expect.poll(async () => (await readLedger(cold, name)).pending).toEqual([]);
    expect(await readLedger(cold, name)).toEqual({
      ...queued,
      pending: [],
      checkpoint: { ...queued.checkpoint, revision: 1 },
    });
    expect(
      server.pushes.slice(beforeReplay).map(({ body, status }) => ({
        id: JSON.parse(body).id,
        status,
      })),
    ).toEqual([{ id: queued.pending[0]?.id, status: 200 }]);
    expect(await readLedger(cold, bName)).toEqual(bLedger);
    expect(await readLedger(cold, "panam")).toEqual(original);
    expect(
      await cold.evaluate(
        async ({ owner, ownerB }) => {
          const harness = window.PanamBench!;
          return [
            await harness.legacyWorkspaceOwner(),
            await harness.downloadedWorkspaceSelected(owner),
            await harness.downloadedWorkspaceSelected(ownerB),
          ];
        },
        { owner, ownerB },
      ),
    ).toEqual([owner, true, true]);
  } finally {
    try {
      await run?.context.close();
      await server.close();
    } finally {
      await pg?.stop();
    }
  }
});
