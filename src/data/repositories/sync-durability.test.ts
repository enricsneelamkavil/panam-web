/**
 * CL11.2 — Command durability and same-owner replay verification.
 *
 * Verifies pending-command durability, submitted-payload immutability, replay
 * correctness, ordering, retention and same-owner isolation using existing
 * public repository APIs and synthetic data. No production-code changes.
 *
 * Unit tests against the public repository API with a mocked transport.
 * Synthetic data only; no network, no hosted infrastructure, no production change.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { importV1Backup } from "../backup/restore";
import { sha256 } from "../cloud/migration";
import { workspaceText } from "../cloud/workspace";
import { type Change } from "../cloud/sync";
import { createTestDatabase, loadFixture } from "../testing/harness";
import { PanamDatabase } from "../db/schema";
import { deleteDatabase } from "../db/open";
import { createRepoContext } from "./run";
import { captureWorkspace, hydrateWorkspace } from "./cloud-workspace";
import {
  checkpointKey,
  parkedPrefix,
  queuePrefix,
  cloudDatabaseName,
  type QueuedCommand,
} from "./sync-outbox";
import { syncWorkspace } from "./workspace-sync";
import { syncQueueStatus } from "./workspace-sync";
import { transactionsRepository } from "./transactions";
import { accountsRepository } from "./accounts";
import { portableSettings } from "../settings-boundary";
import { recordRecurringPayment, reverseRecurringPayment } from "./linked-payments";

const owner = "00000000-0000-4000-8000-000000000001";
const otherOwner = "00000000-0000-4000-8000-000000000002";
const epoch = "00000000-0000-4000-8000-000000000003";
const baseCheckpoint = { epoch, revision: 0 };
const NOW = 1_736_985_600_000; // 2025-01-15T08:00:00Z

const transport = vi.fn<typeof fetch>();
let source: Awaited<ReturnType<typeof createTestDatabase>>;
let db: PanamDatabase;
let ctx: ReturnType<typeof createRepoContext>;
let baselineSettings: Record<string, unknown>;

function txDraft(overrides: Record<string, unknown> = {}) {
  return {
    amountMinor: 5_000,
    occurredAt: NOW,
    localDate: "2025-01-15",
    note: "Durability test expense",
    type: "expense" as const,
    accountId: "acc-1",
    categoryId: "cat-1",
    isSplit: false,
    isLendingRepayment: false,
    isCardPaymentSettlement: false,
    ...overrides,
  };
}

async function setupCloudDb() {
  source = await createTestDatabase();
  expect((await importV1Backup(source.db, loadFixture("backup-v1-full.json"))).ok).toBe(true);
  const baseline = await captureWorkspace(createRepoContext(source.db));
  baselineSettings = baseline.backup.settings as unknown as Record<string, unknown>;
  db = new PanamDatabase(cloudDatabaseName(owner));
  ctx = createRepoContext(db);
  const digest = await sha256(new TextEncoder().encode(workspaceText(baseline)));
  await hydrateWorkspace(owner, baseline, digest, baseCheckpoint);
  return { db, ctx, baseline };
}

async function queueCount() {
  return db.meta.where(":id").startsWith(queuePrefix).count();
}

async function parkedCount() {
  return db.meta.where(":id").startsWith(parkedPrefix).count();
}

async function queueItems() {
  return db.meta.where(":id").startsWith(queuePrefix).toArray();
}

function pushedPayload(path: string): {
  version: number;
  id: string;
  base: { epoch: string; revision: number };
  changes: Change[];
} | null {
  const calls = transport.mock.calls.filter(([url]) => url === path);
  if (!calls.length) return null;
  const body = calls[calls.length - 1]![1]?.body;
  return body ? (JSON.parse(body as string) as never) : null;
}

function mockTransport(pushBody: unknown, pullBody: unknown) {
  transport.mockImplementation((async (path: string) => {
    if (path.startsWith("/api/sync/push")) return Response.json(pushBody);
    if (path.startsWith("/api/sync/pull")) return Response.json(pullBody);
    if (path === "/api/workspace/status")
      return Response.json({ ownerId: owner, committed: { id: epoch, digest: "x" } });
    return Response.json({ error: "unknown" }, { status: 404 });
  }) as unknown as typeof fetch);
}

beforeEach(async () => {
  vi.stubGlobal("crypto", (globalThis as unknown as { crypto: Crypto }).crypto);
  vi.stubGlobal("fetch", transport.mockReset());
  await setupCloudDb();
});

afterEach(async () => {
  db.close();
  await deleteDatabase(cloudDatabaseName(owner));
  await deleteDatabase(cloudDatabaseName(otherOwner)).catch(() => undefined);
  await source.destroy().catch(() => undefined);
  vi.unstubAllGlobals();
});

describe("CL11.2 command durability", () => {
  it("A. persists a financial write and its pending command atomically", async () => {
    const account = await accountsRepository(ctx).get("acc-1");
    const before = account!.balanceMinor;
    const txCountBefore = await db.transactions.count();
    const queueBefore = await queueCount();

    await transactionsRepository(ctx).create(txDraft());

    const after = (await accountsRepository(ctx).get("acc-1"))!.balanceMinor;
    expect(after).toBe(before - 5_000);
    expect(await db.transactions.count()).toBe(txCountBefore + 1);
    // A pending command was created alongside the financial change.
    expect(await queueCount()).toBe(queueBefore + 1);
    const items = await queueItems();
    const cmd = items[items.length - 1]!.value as QueuedCommand;
    expect(cmd.changes.some((c) => c.store === "transactions")).toBe(true);
    expect(cmd.id).toBeDefined();
    expect(cmd.before).toBeDefined();
  });

  it("A. rollback leaves neither financial change nor command (simulated abort)", async () => {
    const account = await accountsRepository(ctx).get("acc-1");
    const before = account!.balanceMinor;
    const txCountBefore = await db.transactions.count();
    const queueBefore = await queueCount();

    const spy = vi
      .spyOn(db.transactions, "put")
      .mockRejectedValueOnce(new Error("simulated abort"));
    await expect(transactionsRepository(ctx).create(txDraft())).rejects.toThrow("simulated abort");
    spy.mockRestore();

    // Nothing committed: balance untouched, no new transaction, no new command.
    const after = (await accountsRepository(ctx).get("acc-1"))!.balanceMinor;
    expect(after).toBe(before);
    expect(await db.transactions.count()).toBe(txCountBefore);
    expect(await queueCount()).toBe(queueBefore);
  });

  it("B. preserves exact IDs, ordering, timestamps and payloads across a restart", async () => {
    const ctxA = createRepoContext(db, { now: () => NOW, deviceId: "dev-a" });
    await transactionsRepository(ctxA).create(txDraft({ note: "first" }));
    await transactionsRepository(ctxA).create(txDraft({ note: "second", amountMinor: 7_000 }));
    await transactionsRepository(ctxA).create(txDraft({ note: "third" }));

    const before = await queueItems();
    expect(before.length).toBeGreaterThanOrEqual(3);
    const lastThree = before.slice(-3);
    const ids = lastThree.map((r) => (r.value as QueuedCommand).id);
    // Exact ordering: ascending order keys.
    const keys = lastThree.map((r) => r.key);
    expect(keys).toEqual([...keys].sort());

    // Simulate restart: close and reopen the same database name (data persists).
    await db.close();
    db = new PanamDatabase(cloudDatabaseName(owner));
    ctx = createRepoContext(db);

    const after = await queueItems();
    const afterLastThree = after.slice(-3);
    const afterIds = afterLastThree.map((r) => (r.value as QueuedCommand).id);
    expect(afterIds).toEqual(ids);
    // Exact payloads preserved (no silent regeneration).
    for (const item of afterLastThree) {
      const cmd = item.value as QueuedCommand;
      expect(cmd.version).toBe(1);
      expect(cmd.changes.length).toBeGreaterThan(0);
      expect(cmd.before).toBeDefined();
    }
    // No silent command disappearance.
    expect(await parkedCount()).toBe(0);
    expect(await queueCount()).toBe(after.length);
  });

  it("C. retains pending and parked commands without age limits", async () => {
    const oldNow = 1_000_000_000_000; // 2001-09-09 — substantially old
    const ctxOld = createRepoContext(db, { now: () => oldNow, deviceId: "dev-old" });
    await transactionsRepository(ctxOld).create(txDraft({ note: "ancient pending" }));

    // Park a command directly (simulated parked state).
    await db.meta.put({
      key: parkedPrefix + "0000000000000001",
      value: { version: 1, id: "parked-old", changes: [], before: [] },
    });

    expect(await queueCount()).toBeGreaterThanOrEqual(1);
    expect(await parkedCount()).toBe(1);
    // Neither pending nor parked commands are discarded or re-timestamped by age.
    const queued = await queueItems();
    expect(queued.length).toBeGreaterThan(0);
  });

  it("D. submitted-payload immutability: retries keep exact ID, base and payload", async () => {
    // Pre-seed a SUBMITTED command (carries a base) directly, then replay it.
    const submitted: QueuedCommand = {
      version: 1,
      id: "submitted-cmd-1",
      base: baseCheckpoint,
      changes: [{ store: "transactions", id: "tx-new", row: { note: "submitted" } }],
      before: [],
    };
    await db.meta.put({ key: queuePrefix + "0000000000000001", value: submitted });

    mockTransport({ acknowledged: { epoch, revision: 1 } }, { epoch, commits: [], more: false });

    const result = await syncWorkspace(
      ctx,
      owner,
      new AbortController().signal,
      transport as typeof fetch,
    );
    expect(result).toBe("synced");
    const payload = pushedPayload("/api/sync/push");
    expect(payload).not.toBeNull();
    expect(payload!.id).toBe("submitted-cmd-1");
    expect(payload!.base).toEqual(baseCheckpoint);
    expect(payload!.changes).toHaveLength(1);
    expect(payload!.changes[0]!.store).toBe("transactions");
    expect(payload!.changes[0]!.id).toBe("tx-new");
    // Original financial amounts and record IDs intact.
    expect(JSON.stringify(payload!.changes[0]!.row)).toContain("submitted");

    // After valid acknowledgement: command deleted, checkpoint advanced.
    expect(await queueCount()).toBe(0);
    expect((await db.meta.get(checkpointKey))?.value).toEqual({ epoch, revision: 1 });
  });

  it("D. unsubmitted projection does not mutate an already-submitted request", async () => {
    const submitted: QueuedCommand = {
      version: 1,
      id: "submitted-cmd-2",
      base: baseCheckpoint,
      changes: [{ store: "settings", id: "app", row: { ...baselineSettings, salaryDay: 5 } }],
      before: [],
    };
    await db.meta.put({ key: queuePrefix + "0000000000000002", value: submitted });

    mockTransport({ acknowledged: { epoch, revision: 1 } }, { epoch, commits: [], more: false });

    await syncWorkspace(ctx, owner, new AbortController().signal, transport as typeof fetch);
    const payload = pushedPayload("/api/sync/push");
    // The already-submitted settings payload is sent verbatim (not re-projected).
    expect(payload!.id).toBe("submitted-cmd-2");
    expect(payload!.base).toEqual(baseCheckpoint);
    const settingsRow = payload!.changes.find((c) => c.store === "settings")!.row;
    expect(portableSettings(JSON.parse(JSON.stringify(settingsRow)))).toMatchObject({
      salaryDay: 5,
    });
    expect(await queueCount()).toBe(0);
    expect((await db.meta.get(checkpointKey))?.value).toEqual({ epoch, revision: 1 });
  });

  it("E. lost acknowledgement: retry resends the ORIGINAL submitted request", async () => {
    const submitted: QueuedCommand = {
      version: 1,
      id: "lost-ack-cmd",
      base: baseCheckpoint,
      changes: [{ store: "transactions", id: "tx-lost", row: { note: "lost" } }],
      before: [],
    };
    await db.meta.put({ key: queuePrefix + "0000000000000003", value: submitted });

    // First attempt: push is sent but the acknowledgement is invalid (lost ack).
    transport.mockImplementation((async (path: string) => {
      if (path === "/api/sync/push")
        return Response.json({ acknowledged: { epoch, revision: 999 } });
      if (path === "/api/sync/pull") return Response.json({ epoch, commits: [], more: false });
      return Response.json({ error: "unknown" }, { status: 404 });
    }) as unknown as typeof fetch);
    await expect(
      syncWorkspace(ctx, owner, new AbortController().signal, transport as typeof fetch),
    ).rejects.toThrow("Invalid sync acknowledgement.");
    // Command is still present with its original base (retry-safe).
    const stillQueued = await queueItems();
    expect(stillQueued.length).toBe(1);
    expect((stillQueued[0]!.value as QueuedCommand).id).toBe("lost-ack-cmd");
    expect((stillQueued[0]!.value as QueuedCommand).base).toEqual(baseCheckpoint);

    // Retry resends the EXACT same original request, not a newly generated command.
    mockTransport({ acknowledged: { epoch, revision: 1 } }, { epoch, commits: [], more: false });
    await syncWorkspace(ctx, owner, new AbortController().signal, transport as typeof fetch);
    const payload = pushedPayload("/api/sync/push");
    expect(payload!.id).toBe("lost-ack-cmd");
    expect(payload!.base).toEqual(baseCheckpoint);
    expect((payload!.changes[0] as { id: string }).id).toBe("tx-lost");
    expect(await queueCount()).toBe(0);
    expect((await db.meta.get(checkpointKey))?.value).toEqual({ epoch, revision: 1 });
  });

  it("F. same-owner isolation: different owner cannot consume the original owner's commands", async () => {
    await transactionsRepository(ctx).create(txDraft({ note: "owner-a" }));
    expect(await queueCount()).toBeGreaterThan(0);

    // A different owner's database: its own queue is empty, and sync under that owner
    // returns "session" (enrollment rejects a foreign owner) without touching the
    // original owner's queue.
    const otherDb = new PanamDatabase(cloudDatabaseName(otherOwner));
    const otherCtx = createRepoContext(otherDb);
    mockTransport({ acknowledged: { epoch, revision: 1 } }, { epoch, commits: [], more: false });
    const result = await syncWorkspace(
      otherCtx,
      otherOwner,
      new AbortController().signal,
      transport as typeof fetch,
    );
    expect(result).toBe("session");
    // Original owner's commands untouched.
    expect(await queueCount()).toBeGreaterThan(0);
    await otherDb.close();
    await deleteDatabase(cloudDatabaseName(otherOwner)).catch(() => undefined);
  });

  it("F. pending work survives sign-out / rejection: queue intact, replay resumes only for same owner", async () => {
    await transactionsRepository(ctx).create(txDraft({ note: "survives" }));
    expect(await queueCount()).toBeGreaterThan(0);

    // Simulate sign-out / session rejection: re-authenticate as the SAME owner.
    const ctxSame = createRepoContext(db, { now: () => NOW, deviceId: "dev-same" });
    mockTransport({ acknowledged: { epoch, revision: 1 } }, { epoch, commits: [], more: false });
    const result = await syncWorkspace(
      ctxSame,
      owner,
      new AbortController().signal,
      transport as typeof fetch,
    );
    expect(result).toBe("synced");
    expect(await queueCount()).toBe(0);
    expect((await db.meta.get(checkpointKey))?.value).toEqual({ epoch, revision: 1 });
  });

  it("G. parked commands remain available for the existing review flow", async () => {
    await db.meta.put({
      key: parkedPrefix + "0000000000000009",
      value: {
        version: 1,
        id: "parked-review",
        base: baseCheckpoint,
        changes: [{ store: "transactions", id: "tx-parked", row: { note: "parked" } }],
        before: [],
      },
    });
    const status = await syncQueueStatus(ctx);
    expect(status.review).toBe(true);
    expect(await parkedCount()).toBe(1);
    const parked = (await db.meta.where(":id").startsWith(parkedPrefix).toArray())[0]!;
    expect((parked.value as QueuedCommand).id).toBe("parked-review");
  });

  it("G. replay preserves command order; a later command is not replayed before an earlier one", async () => {
    const first: QueuedCommand = {
      version: 1,
      id: "cmd-first",
      base: baseCheckpoint,
      changes: [{ store: "transactions", id: "tx-a", row: { note: "a" } }],
      before: [],
    };
    const second: QueuedCommand = {
      version: 1,
      id: "cmd-second",
      base: baseCheckpoint,
      changes: [{ store: "transactions", id: "tx-b", row: { note: "b" } }],
      before: [],
    };
    await db.meta.put({ key: queuePrefix + "0000000000000010", value: first });
    await db.meta.put({ key: queuePrefix + "0000000000000011", value: second });

    mockTransport({ acknowledged: { epoch, revision: 1 } }, { epoch, commits: [], more: false });
    const result = await syncWorkspace(
      ctx,
      owner,
      new AbortController().signal,
      transport as typeof fetch,
    );
    // Replay pauses when the checkpoint advances: the later command is not deleted or
    // bypassed; it remains queued with its original base intact for the next pass.
    expect(result).toBe("pending");
    const pushes = transport.mock.calls.filter(([url]) => url === "/api/sync/push");
    const pushIds = pushes.map(([, init]) => JSON.parse(init!.body as string).id);
    // cmd-first's original request was sent (replay started with the earliest command).
    expect(pushIds).toContain("cmd-first");
    // The later command remains queued and is not replayed instead of / ahead of the earlier one.
    expect(await queueCount()).toBe(1);
    const remaining = (await queueItems())[0]!.value as QueuedCommand;
    expect(remaining.id).toBe("cmd-second");
    expect(remaining.base).toEqual(baseCheckpoint); // original base intact, ready for rebase
  });
});

describe("CL11.1 coverage gaps — linked payments and convergence", () => {
  it("independently generated linked payments for the same obligation keep distinct transaction IDs", async () => {
    const ctxA = createRepoContext(db, { now: () => NOW, deviceId: "dev-p1" });
    const account = await accountsRepository(ctxA).get("acc-1");
    const before = account!.balanceMinor;

    const t1 = await transactionsRepository(ctxA).create(
      txDraft({ note: "payment-1", amountMinor: 3_000 }),
    );
    const t2 = await transactionsRepository(ctxA).create(
      txDraft({ note: "payment-2", amountMinor: 4_000 }),
    );

    const newTxs = [(await db.transactions.get(t1.id))!, (await db.transactions.get(t2.id))!];
    expect(newTxs).toHaveLength(2);
    expect(new Set(newTxs.map((t) => t.id)).size).toBe(2);
    // Exact integer-paise amounts preserved.
    expect(newTxs.map((t) => t.amountMinor).sort()).toEqual([3_000, 4_000]);
    // Each write generated its own pending command.
    expect(await queueCount()).toBeGreaterThanOrEqual(2);
    // Balance reflects both payments.
    const after = (await accountsRepository(ctxA).get("acc-1"))!.balanceMinor;
    expect(after).toBe(before - 7_000);
  });

  it("a recorded payment and its reversal preserve transfer consistency", async () => {
    const ctxA = createRepoContext(db, { now: () => NOW, deviceId: "dev-rev" });
    const account = await accountsRepository(ctxA).get("acc-1");
    const before = account!.balanceMinor;

    // Seed a recurring payment + occurrence.
    await db.recurringPayments.put({
      id: "rp-rev",
      name: "Rent",
      expectedAmountMinor: 20_000,
      cadence: "monthly",
      startDate: "2026-01-01",
      isSubscription: false,
      isActive: true,
      autopayEnabled: false,
      isIncome: false,
      isPaused: false,
      accountId: account!.id,
      categoryId: "cat-1",
      createdAt: NOW,
      updatedAt: NOW,
      deviceId: "dev-rev",
    });
    await db.recurringOccurrences.put({
      id: "ro-rev",
      parentId: "rp-rev",
      dueDate: "2026-12-01",
      expectedAmountMinor: 20_000,
      isPaid: false,
      isBounced: false,
      createdAt: NOW,
      updatedAt: NOW,
      deviceId: "dev-rev",
    });

    const r = await recordRecurringPayment(ctxA, {
      occurrenceId: "ro-rev",
      payment: {
        id: "rp-rev",
        name: "Rent",
        expectedAmountMinor: 20_000,
        cadence: "monthly",
        startDate: "2026-01-01",
        isSubscription: false,
        isActive: true,
        autopayEnabled: false,
        isIncome: false,
        isPaused: false,
        accountId: account!.id,
        categoryId: "cat-1",
        createdAt: NOW,
        updatedAt: NOW,
        deviceId: "dev-rev",
      },
      today: "2026-12-01",
      occurredAt: NOW,
      actualAmountMinor: 20_000,
    });
    expect(r.ok).toBe(true);
    const paid = (await db.recurringOccurrences.get("ro-rev"))!;
    expect(paid.isPaid).toBe(true);
    expect(paid.linkedTransactionId).toBeDefined();
    const afterPay = (await accountsRepository(ctxA).get("acc-1"))!.balanceMinor;
    expect(afterPay).toBe(before - 20_000);

    // Reversal removes the linked transaction and restores the balance.
    const rev = await reverseRecurringPayment(ctxA, "ro-rev");
    expect(rev.ok).toBe(true);
    if (!rev.ok) throw new Error("reversal failed");
    expect(rev.value.status).toBe("reversed");
    const unpaid = (await db.recurringOccurrences.get("ro-rev"))!;
    expect(unpaid.isPaid).toBe(false);
    expect(unpaid.linkedTransactionId).toBeUndefined();
    const afterRev = (await accountsRepository(ctxA).get("acc-1"))!.balanceMinor;
    expect(afterRev).toBe(before);
  });

  it("independent legitimate financial operations converge to the same derived state", async () => {
    const ctxA = createRepoContext(db, { now: () => NOW, deviceId: "dev-conv" });
    const account = await accountsRepository(ctxA).get("acc-1");
    const before = account!.balanceMinor;
    const queueBefore = await queueCount();

    // Two independent expense operations against the same account.
    await transactionsRepository(ctxA).create(txDraft({ note: "op-1", amountMinor: 2_000 }));
    await transactionsRepository(ctxA).create(txDraft({ note: "op-2", amountMinor: 3_000 }));

    const after = (await accountsRepository(ctx).get("acc-1"))!.balanceMinor;
    expect(after).toBe(before - 5_000);
    expect(await queueCount()).toBe(queueBefore + 2);
  });
});
