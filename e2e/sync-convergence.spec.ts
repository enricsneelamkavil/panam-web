import {
  test,
  expect,
  devices as profiles,
  type Page,
  type APIRequestContext,
} from "@playwright/test";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { serveCr3Export, startCr3Database } from "../e2e-pw/cr3-server";
import { validateWorkspace, workspaceText, type Workspace } from "../src/data/cloud/workspace";
import { MIGRATION_CHUNK_BYTES } from "../src/data/cloud/migration";
import type { Checkpoint, Change } from "../src/data/cloud/sync";
import type { UnitOfWork } from "../src/data/repositories/unit-of-work";
import type { QueuedCommand } from "../src/data/repositories/sync-outbox";

declare global {
  interface Window {
    device: UnitOfWork;
    syncOwner: string;
  }
}
const date = "2026-01-15";
const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

async function harness(page: Page) {
  await page.goto("/offline.html");
  await page.addScriptTag({
    type: "module",
    content: await readFile("e2e-pw/harness-dist/persistence-harness.mjs", "utf8"),
  });
  await page.waitForFunction(() => Boolean(window.PanamBench));
}

async function bootstrap(page: Page, deviceId: string) {
  await page.evaluate(async (deviceId) => {
    const B = window.PanamBench!;
    const { ownerId, workspace, checkpoint, digest } = await (await fetch("/api/workspace")).json();
    await B.hydrateWorkspace(ownerId, workspace, digest, checkpoint);
    await B.downloadedWorkspaceSelected(ownerId, true);
    window.device = B.unitOfWorkFor(await B.open("panam-cloud-" + ownerId), { deviceId });
    window.syncOwner = ownerId;
  }, deviceId);
}

function sync(page: Page) {
  return page.evaluate(() =>
    window.PanamBench!.syncWorkspace(
      window.device.ctx,
      window.syncOwner,
      new AbortController().signal,
    ),
  );
}

function review(page: Page, choice?: "reapply" | "cloud") {
  return page.evaluate(async (choice) => {
    const B = window.PanamBench!;
    const ctx = window.device.ctx;
    const review = await B.reviewWorkspaceChanges(ctx, window.syncOwner);
    if (review.groups.length !== 1) throw new Error("Expected one pending command group");
    const group = review.groups[0]!;
    await B.applyWorkspaceReview(
      ctx,
      window.syncOwner,
      review,
      choice ? { [group.id]: choice } : {},
    );
    return {
      reason: group.reason,
      requiresChoice: group.requiresChoice,
      cloud: group.differences.map((d) => d.cloud),
    };
  }, choice);
}

async function state(page: Page) {
  return page.evaluate(async () => {
    const ctx = window.device.ctx;
    const meta = ctx.db.meta;
    return {
      workspace: await window.PanamBench!.captureWorkspace(ctx),
      checkpoint: (await meta.get("cloud.sync.checkpoint"))?.value,
      pending: (await meta.where(":id").startsWith("cloud.sync.command.").toArray()).map(
        (r) => (r.value as QueuedCommand).id,
      ),
      parked: await meta.where(":id").startsWith("cloud.sync.parked.").count(),
      conflict: Boolean(await meta.get("cloud.sync.conflict")),
    };
  });
}

async function authoritative(request: APIRequestContext) {
  const response = await request.get("/api/workspace");
  expect(response.status()).toBe(200);
  const { workspace, checkpoint, digest } = (await response.json()) as {
    workspace: Workspace;
    checkpoint: Checkpoint;
    digest: string;
  };
  expect(hash(Buffer.from(workspaceText(workspace)))).toBe(digest);
  return { workspace: validateWorkspace(workspace), checkpoint };
}

async function converged(a: Page, b: Page, revision: number) {
  for (const page of [a, b]) expect(await sync(page)).toBe("synced");
  const cloud = await authoritative(a.request);
  expect(cloud.checkpoint.revision).toBe(revision);
  // Both writers have finished. Pull any revision committed after the first device synced.
  for (const page of [a, b]) {
    expect(await sync(page)).toBe("synced");
    const replica = await state(page);
    expect(replica).toMatchObject({
      checkpoint: cloud.checkpoint,
      pending: [],
      parked: 0,
      conflict: false,
    });
    expect(workspaceText(replica.workspace) === workspaceText(cloud.workspace)).toBe(true);
  }
  return cloud;
}

test("two devices converge through publication, conflicts and interrupted financial commands", async ({
  browser,
}, info) => {
  const bin = process.env.PANAM_CR3_PG_BIN;
  const dir = process.env.PANAM_CR3_CLOUD_EXPORT;
  test.skip(!bin || !dir, "Requires the local PostgreSQL binaries and cloud-enabled export.");
  test.setTimeout(120_000);
  const server = await serveCr3Export(dir!);
  const devices = [];
  let pg: Awaited<ReturnType<typeof startCr3Database>> | undefined;
  try {
    pg = await startCr3Database(info.outputPath("db"), bin!, server.origin);
    server.installApi(pg.api);
    const profile =
      profiles[info.project.name === "mobile-safari" ? "iPhone 13" : "Desktop Chrome"];
    const first = await browser.newContext({
      ...profile,
      baseURL: server.origin,
      serviceWorkers: "block",
    });
    devices.push(first);
    const a = await first.newPage();
    await harness(a);
    async function guest(request: APIRequestContext) {
      expect(
        (
          await request.post("/api/auth/sign-in/anonymous", { headers: { origin: server.origin } })
        ).status(),
      ).toBe(204);
      return (await (await request.get("/api/session")).json()).ownerId as string;
    }
    const owner = await guest(a.request);
    const second = await browser.newContext({
      ...profile,
      baseURL: server.origin,
      storageState: await first.storageState(),
      serviceWorkers: "block",
    });
    devices.push(second);
    const b = await second.newPage();
    await harness(b);
    const foreign = await browser.newContext({ baseURL: server.origin });
    devices.push(foreign);
    const other = await guest(foreign.request);
    expect(other).not.toBe(owner);

    const { ws, bank, card, wallet, occurrence, parent } = await a.evaluate(async (date) => {
      const B = window.PanamBench!;
      const db = await B.open("cr4-source");
      try {
        const u = B.unitOfWorkFor(db);
        const bank = await u.accounts.create({
          name: "CR4 Bank",
          type: "bank",
          balanceMinor: 100_000,
        });
        const card = await u.accounts.create({
          name: "CR4 Card",
          type: "creditCard",
          balanceMinor: 15_000,
        });
        const wallet = await u.accounts.create({
          name: "CR4 Wallet",
          type: "wallet",
          balanceMinor: 0,
        });
        const parent = await u.recurringPayments.create({
          name: "CR4 recurring",
          expectedAmountMinor: 999,
          cadence: "monthly",
          startDate: date,
          accountId: bank.id,
          isSubscription: false,
          isActive: true,
          autopayEnabled: false,
          isIncome: false,
          isPaused: false,
        });
        const occurrence = await u.recurringOccurrences.create({
          parentId: parent.id,
          dueDate: date,
          expectedAmountMinor: 999,
          isPaid: false,
          isBounced: false,
        });
        return {
          ws: await B.captureWorkspace(u.ctx),
          bank: bank.id,
          card: card.id,
          wallet: wallet.id,
          occurrence: occurrence.id,
          parent: parent.id,
        };
      } finally {
        db.close();
      }
    }, date);
    ws.importBatches.push({
      id: "batch",
      kind: "statement",
      status: "review",
      createdAt: 1,
      sourceLabel: "Synthetic",
    });
    for (let i = 0; i < 3; i++)
      ws.importCandidates.push({
        id: "item-" + i,
        batchId: "batch",
        kind: "statementLine",
        status: "pending",
        createdAt: 1,
        fingerprint: "line-" + i,
        payload: { text: "x".repeat(200_000) },
      });
    const bytes = Buffer.from(workspaceText(ws));
    const digest = hash(bytes);
    const root = "/api/workspace/migration";
    const headers = { origin: server.origin, "x-panam-workspace-owner": owner };
    const publish = () => a.request.post(root + "/" + digest + "/publish", { headers });
    const start = (sum = digest) =>
      a.request.post(root + "/start", { headers, data: { digest: sum, bytes: bytes.length } });
    await test.step("resume an incomplete publication and retain its original receipt", async () => {
      expect(await (await start()).json()).toEqual({ received: [] });
      const chunk = (n: number, data: Buffer, request = a.request, ownerHeaders = headers) =>
        request.post(root + "/" + digest + "/chunks/" + n, {
          headers: { ...ownerHeaders, "x-panam-chunk-sha256": hash(data) },
          data,
        });
      const zero = bytes.subarray(0, MIGRATION_CHUNK_BYTES);
      for (let retry = 0; retry < 2; retry++) expect((await chunk(0, zero)).status()).toBe(200);
      expect((await chunk(0, Buffer.alloc(zero.length, 1))).status()).toBe(409);
      expect((await chunk(0, zero, foreign.request)).status()).toBe(409);
      expect(
        (
          await chunk(0, zero, foreign.request, { ...headers, "x-panam-workspace-owner": other })
        ).status(),
      ).toBe(409);
      expect((await publish()).status()).toBe(409);
      expect((await a.request.get("/api/workspace")).status()).toBe(404);
      expect(await (await start()).json()).toEqual({ received: [0] });
      expect((await chunk(1, bytes.subarray(MIGRATION_CHUNK_BYTES))).status()).toBe(200);
      const receipts = await Promise.all([publish(), publish()]);
      for (const r of receipts) expect(r.status()).toBe(200);
      expect(await receipts[1]!.json()).toEqual(await receipts[0]!.json());
      expect((await start("1".repeat(64))).status()).toBe(409);
      expect((await foreign.request.get("/api/workspace")).status()).toBe(404);
      expect((await authoritative(a.request)).workspace).toEqual(ws);
    });
    await Promise.all([bootstrap(a, "A"), bootstrap(b, "B")]);
    const [one, two] = await Promise.all([
      a.evaluate(() => window.device.people.create({ name: "One" })),
      b.evaluate(() => window.device.people.create({ name: "Two" })),
    ]);
    await test.step("race independent commits at revision zero", async () => {
      const results = await Promise.all([sync(a), sync(b)]);
      expect([...results].sort()).toEqual(["conflict", "synced"]);
      const loser = results[0] === "conflict" ? a : b;
      expect((await state(loser)).pending).toHaveLength(1);
      expect(await review(loser)).toMatchObject({ reason: "", requiresChoice: false });
      const cloud = await converged(a, b, 2);
      expect(cloud.workspace.backup.people.map((r) => r.id).sort()).toEqual(
        [one.id, two.id].sort(),
      );
    });
    await test.step("reapply compatible offline edits and keep a cloud deletion", async () => {
      await second.setOffline(true);
      await b.evaluate((id) => window.device.people.update(id, { name: "Offline name" }), one.id);
      await a.evaluate((id) => window.device.people.update(id, { name: "Remote name" }), one.id);
      expect(await sync(a)).toBe("synced");
      expect((await state(a)).checkpoint).toMatchObject({ revision: 3 });
      await a.evaluate(
        (id) => window.device.people.update(id, { name: "Latest remote name" }),
        one.id,
      );
      expect(await sync(a)).toBe("synced");
      expect((await state(b)).checkpoint).toMatchObject({ revision: 2 });
      await second.setOffline(false);
      expect(await sync(b)).toBe("conflict");
      expect(await review(b, "reapply")).toMatchObject({
        reason: "",
        requiresChoice: true,
        cloud: [{ name: "Latest remote name" }],
      });
      const updated = await converged(a, b, 5);
      expect(updated.workspace.backup.people.find((r) => r.id === one.id)?.name).toBe(
        "Offline name",
      );
      await b.evaluate((id) => window.device.people.update(id, { name: "Stale edit" }), two.id);
      const [stale] = (await state(b)).pending;
      await a.evaluate((id) => window.device.people.remove(id), two.id);
      expect(await sync(a)).toBe("synced");
      expect(await sync(b)).toBe("conflict");
      await expect(review(b, "reapply")).rejects.toThrow("deleted");
      expect((await state(b)).pending).toEqual([stale]);
      expect((await review(b, "cloud")).reason).toContain("deleted");
      const archive = await b.evaluate(async () =>
        (
          await window.device.ctx.db.meta.where(":id").startsWith("cloud.sync.archive.").toArray()
        ).flatMap((r) => (r.value as { commands: QueuedCommand[] }).commands.map((c) => c.id)),
      );
      expect(archive).toEqual([stale]);
      const cloud = await converged(a, b, 6);
      expect(cloud.workspace.backup.people.map((r) => r.id)).toEqual([one.id]);
      const resurrect = await a.request.post("/api/sync/push", {
        headers,
        data: {
          version: 1,
          id: crypto.randomUUID(),
          base: cloud.checkpoint,
          changes: [{ store: "people", id: two.id, row: two }],
        },
      });
      expect(await resurrect.json()).toEqual({ conflict: cloud.checkpoint });
    });
    const ids = await a.evaluate(
      async ({ bank, card, wallet, parent, occurrence, date }) => {
        const B = window.PanamBench!,
          u = window.device;
        const draft = {
          occurredAt: 1_768_435_200_000,
          localDate: date,
          accountId: bank,
          isSplit: false,
          isLendingRepayment: false,
          isCardPaymentSettlement: false,
        };
        const expense = await u.transactions.create({
          ...draft,
          type: "expense",
          amountMinor: 1234,
          note: "ordinary",
        });
        const transfer = await u.transactions.create({
          ...draft,
          type: "selfTransfer",
          toAccountId: wallet,
          amountMinor: 2500,
          note: "transfer",
        });
        const payment = await B.recordCardPayment(u.ctx, {
          type: "billPayment",
          cardId: card,
          sourceAccountId: bank,
          amountMinor: 4000,
          date,
          occurredAt: draft.occurredAt,
          note: "card",
        });
        if (!payment.ok) throw Error(payment.error.message);
        const recurring = await B.recordRecurringPayment(u.ctx, {
          occurrenceId: occurrence,
          payment: (await u.recurringPayments.get(parent))!,
          actualAmountMinor: 999,
          today: date,
          paidOn: date,
          occurredAt: draft.occurredAt,
        });
        if (!recurring.ok) throw Error(recurring.error.message);
        return {
          expense: expense.id,
          transfer: transfer.id,
          card: payment.value.payment.id,
          leg: payment.value.sourceTransactionId,
          recurring: recurring.value.transactionId,
        };
      },
      { bank, card, wallet, parent, occurrence, date },
    );
    const pending = (await state(a)).pending;
    expect(pending).toHaveLength(4);
    await test.step("interrupt after one acknowledged command and before the next push", async () => {
      let pushes = 0;
      await a.route("**/api/sync/push", (route) =>
        ++pushes === 2 ? route.abort() : route.continue(),
      );
      await expect(sync(a)).rejects.toThrow();
      await a.unroute("**/api/sync/push");
      expect((await state(a)).pending).toEqual(pending.slice(1));
      const partial = await authoritative(a.request);
      expect(partial.checkpoint.revision).toBe(7);
      expect(partial.workspace.backup.transactions.map((t) => t.id)).toEqual([ids.expense]);
      await b.route("**/api/sync/pull?*", (route) => route.abort());
      await expect(sync(b)).rejects.toThrow();
      expect((await state(b)).checkpoint).toMatchObject({ revision: 6 });
      await b.unroute("**/api/sync/pull?*");
    });
    const cloud = await converged(a, b, 10);
    const ledger = cloud.workspace.backup;
    expect(Object.fromEntries(ledger.accounts.map((r) => [r.id, r.balanceMinor]))).toEqual({
      [bank]: 91_267,
      [wallet]: 2500,
      [card]: 11000,
    });
    expect(ledger.transactions.map((r) => r.id).sort()).toEqual(
      [ids.expense, ids.transfer, ids.leg, ids.recurring].sort(),
    );
    expect(ledger.transactions.find((r) => r.id === ids.transfer)).toMatchObject({
      accountId: bank,
      toAccountId: wallet,
      amountMinor: 2500,
    });
    expect(ledger.cardPayments).toMatchObject([
      { id: ids.card, sourceTransactionId: ids.leg, cardId: card, sourceAccountId: bank },
    ]);
    expect(ledger.recurringOccurrences).toMatchObject([
      { id: occurrence, parentId: parent, isPaid: true, linkedTransactionId: ids.recurring },
    ]);
    const journal = await a.request.get(
      "/api/sync/pull?epoch=" + cloud.checkpoint.epoch + "&after=6",
      { headers },
    );
    const { commits } = (await journal.json()) as {
      commits: { revision: number; changes: Change[] }[];
    };
    expect(commits.map((c) => c.revision)).toEqual([7, 8, 9, 10]);
    expect(commits.map((c) => c.changes.map((r) => r.id).sort())).toEqual(
      [
        [bank, ids.expense],
        [bank, wallet, ids.transfer],
        [bank, card, ids.card, ids.leg],
        [bank, occurrence, ids.recurring],
      ].map((group) => group.sort()),
    );
    for (const [index, id] of pending.entries()) {
      const sent = server.pushes.map((p) => JSON.parse(p.body)).find((c) => c.id === id);
      expect(sent).toBeDefined();
      const retry = await a.request.post("/api/sync/push", { headers, data: sent });
      expect(await retry.json()).toEqual({
        acknowledged: { ...cloud.checkpoint, revision: 7 + index },
      });
    }
    const transferCommand = server.pushes
      .map((p) => JSON.parse(p.body))
      .find((c) => c.id === pending[1]);
    const alteredReplay = await a.request.post("/api/sync/push", {
      headers,
      data: {
        ...transferCommand,
        changes: transferCommand.changes.slice(0, 1),
      },
    });
    expect(alteredReplay.status()).toBe(422);
    const repeated = await publish();
    expect(await repeated.json()).toMatchObject({ id: cloud.checkpoint.epoch, digest });
    await converged(a, b, 10);
    for (const page of [a, b]) {
      await page.goto("/accounts/");
      await expect(page.getByText("CR4 Bank", { exact: true })).toBeVisible();
    }
  } finally {
    try {
      await Promise.all(devices.map((ctx) => ctx.close()));
      await server.close();
    } finally {
      await pg?.stop();
    }
  }
});
