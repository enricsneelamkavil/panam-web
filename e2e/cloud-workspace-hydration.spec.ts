import { devices, expect, test, type BrowserContext, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";

import { serveCr3Export, startCr3Database } from "../e2e-pw/cr3-server";
import type { Checkpoint } from "../src/data/cloud/sync";
import { workspaceText, type Workspace } from "../src/data/cloud/workspace";
import { checkpointKey, queuePrefix } from "../src/data/repositories/sync-outbox";

async function harness(page: Page) {
  if (await page.evaluate(() => Boolean(window.PanamBench))) return;
  await page.addScriptTag({
    type: "module",
    content: await readFile("e2e-pw/harness-dist/persistence-harness.mjs", "utf8"),
  });
  await page.waitForFunction(() => Boolean(window.PanamBench));
}

function overview(page: Page) {
  return page.getByRole("heading", { name: "Overview", exact: true, level: 1 });
}

async function ledger(page: Page, name: string) {
  await harness(page);
  return page.evaluate(
    async ({ name, checkpointKey, queuePrefix }) => {
      const repo = window.PanamBench!;
      const db = await repo.open(name);
      try {
        return {
          workspace: await repo.captureWorkspace(repo.unitOfWorkFor(db).ctx),
          checkpoint: (await db.meta.get(checkpointKey))?.value,
          pending: await db.meta.where(":id").startsWith(queuePrefix).toArray(),
        };
      } finally {
        db.close();
      }
    },
    { name, checkpointKey, queuePrefix },
  );
}

async function addLedger(page: Page, name: string) {
  await harness(page);
  return page.evaluate(async (name) => {
    const repo = window.PanamBench!;
    const db = await repo.open(name);
    try {
      const accountId = await repo.seedBank(db, "CL3 synthetic bank", 100_000);
      const transactionId = await repo.createTx(db, {
        accountId,
        amountMinor: 12_345,
        occurredAt: Date.UTC(2026, 0, 1),
        localDate: "2026-01-01",
        note: "CL3 synthetic expense",
        type: "expense",
        isSplit: false,
        isLendingRepayment: false,
        isCardPaymentSettlement: false,
      });
      return { accountId, transactionId };
    } finally {
      db.close();
    }
  }, name);
}

test("bootstraps, rehydrates and reuses isolated owner data while preserving the original ledger", async ({
  browser,
}, info) => {
  const bin = process.env.PANAM_CL31_PG_BIN;
  const dir = process.env.PANAM_CL31_CLOUD_EXPORT;
  test.skip(!bin || !dir, "Requires disposable PostgreSQL and a cloud-enabled static export.");
  const server = await serveCr3Export(dir!);
  const contexts: BrowserContext[] = [];
  let pg: Awaited<ReturnType<typeof startCr3Database>> | undefined;
  try {
    pg = await startCr3Database(info.outputPath("db"), bin!, server.origin);
    server.installApi(pg.api);
    const profile = devices[info.project.name === "mobile-safari" ? "iPhone 13" : "Desktop Chrome"];
    const first = await browser.newContext({
      ...profile,
      baseURL: server.origin,
      serviceWorkers: "block",
    });
    contexts.push(first);
    const a = await first.newPage();
    await a.goto("/login/");
    await a.getByRole("button", { name: "Continue as guest" }).click();
    await expect(a).toHaveURL(/\/today\/$/);
    await expect(overview(a)).toBeVisible();
    const session = await a.request.get("/api/session");
    expect(session.ok()).toBe(true);
    const { ownerId } = (await session.json()) as { ownerId: string };
    const name = `panam-cloud-${ownerId}`;
    const empty = await ledger(a, name);
    expect(empty.workspace.backup.categories).toHaveLength(21);
    expect(empty.workspace.backup.accounts).toEqual([]);
    expect(empty.checkpoint).toMatchObject({ revision: 0 });

    const { accountId, transactionId } = await addLedger(a, name);
    async function cloudCopy() {
      const response = await a.request.get("/api/workspace");
      expect(response.ok()).toBe(true);
      return (await response.json()) as { workspace: Workspace; checkpoint: Checkpoint };
    }
    await expect.poll(async () => (await cloudCopy()).workspace.backup.transactions.length).toBe(1);
    const authoritative = await cloudCopy();
    expect(authoritative.workspace.backup.accounts).toMatchObject([
      { id: accountId, balanceMinor: 87_655 },
    ]);
    expect(authoritative.workspace.backup.transactions).toMatchObject([
      { id: transactionId, accountId, amountMinor: 12_345 },
    ]);

    const second = await browser.newContext({
      ...profile,
      baseURL: server.origin,
      storageState: await first.storageState(),
      serviceWorkers: "block",
    });
    contexts.push(second);
    const b = await second.newPage();
    await b.route("**/api/workspace", (route) => route.abort(), { times: 1 });
    await b.goto("/today/");
    await expect(
      b.getByRole("alert").filter({ hasText: "Could not open your workspace" }),
    ).toBeVisible();
    await expect(overview(b)).toHaveCount(0);
    await b.getByRole("button", { name: "Try again" }).click();
    await expect(overview(b)).toBeVisible();
    const hydrated = await ledger(b, name);
    expect(workspaceText(hydrated.workspace)).toBe(workspaceText(authoritative.workspace));
    expect(hydrated.checkpoint).toEqual(authoritative.checkpoint);
    expect(hydrated.pending).toEqual([]);

    server.setPushMode("hold");
    await b.evaluate(async (name) => {
      const repo = window.PanamBench!;
      const db = await repo.open(name);
      try {
        await repo.unitOfWorkFor(db).settings.update({ salaryDay: 19 });
      } finally {
        db.close();
      }
    }, name);
    const queued = await ledger(b, name);
    expect(queued.pending).toHaveLength(1);
    let downloads = 0;
    b.on("request", (request) => {
      if (new URL(request.url()).pathname === "/api/workspace") downloads += 1;
    });
    await b.reload();
    await expect(overview(b)).toBeVisible();
    const reopened = await ledger(b, name);
    expect(reopened.pending.map(({ value }) => (value as { id: string }).id)).toEqual(
      queued.pending.map(({ value }) => (value as { id: string }).id),
    );
    expect(reopened.workspace.backup.settings.salaryDay).toBe(19);
    expect(reopened.checkpoint).toEqual(authoritative.checkpoint);
    expect(downloads).toBe(0);

    const original = await browser.newContext({
      ...profile,
      baseURL: server.origin,
      storageState: await first.storageState(),
      serviceWorkers: "block",
    });
    contexts.push(original);
    const c = await original.newPage();
    await c.goto("/offline.html");
    await addLedger(c, "panam");
    const before = await ledger(c, "panam");
    await c.goto("/today/");
    await expect(c.getByRole("heading", { name: "Choose a workspace" })).toBeVisible();
    await expect(c.getByRole("region", { name: "Original local workspace" })).toBeVisible();
    await expect(c.getByRole("region", { name: "Cloud workspace" })).toBeVisible();
    await expect(overview(c)).toHaveCount(0);
    expect(workspaceText((await ledger(c, "panam")).workspace)).toBe(
      workspaceText(before.workspace),
    );
    expect(await cloudCopy()).toEqual(authoritative);
  } finally {
    try {
      await Promise.all(contexts.map((context) => context.close()));
    } finally {
      try {
        await server.close();
      } finally {
        await pg?.stop();
      }
    }
  }
});
