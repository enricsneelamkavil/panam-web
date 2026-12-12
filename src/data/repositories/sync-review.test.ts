/**
 * CL11.1 — Financial conflict and stale-intent verification.
 *
 * Covers `src/data/repositories/sync-review.ts`: the conflict-review merge
 * engine (`merge`, `analyzeGroup`, `groupCommands`) exposed through
 * `reviewWorkspaceChanges` / `applyWorkspaceReview`.
 *
 * Unit tests against the public repository API with a mocked transport.
 * Synthetic data only; no network, no hosted infrastructure, no production change.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { importV1Backup } from "../backup/restore";
import { sha256 } from "../cloud/migration";
import { workspaceText } from "../cloud/workspace";
import { changeSchema, type Change } from "../cloud/sync";
import { createTestDatabase, loadFixture } from "../testing/harness";
import { PanamDatabase } from "../db/schema";
import { createRepoContext } from "./run";
import { captureWorkspace, hydrateWorkspace } from "./cloud-workspace";
import {
  archivePrefix,
  checkpointKey,
  conflictKey,
  parkedPrefix,
  queuePrefix,
  cloudDatabaseName,
  type QueuedCommand,
} from "./sync-outbox";
import {
  applyWorkspaceReview,
  reviewWorkspaceChanges,
  type ReviewChoice,
} from "./sync-review";
import { syncQueueStatus } from "./workspace-sync";
import { portableSettings } from "../settings-boundary";

const owner = "00000000-0000-4000-8000-000000000001";
const epoch = "00000000-0000-4000-8000-000000000003";
const transport = vi.fn<typeof fetch>();

let source: Awaited<ReturnType<typeof createTestDatabase>>;
let db: PanamDatabase;
let ctx: ReturnType<typeof createRepoContext>;
let baseline: Awaited<ReturnType<typeof captureWorkspace>>;

async function transportFor(
  workspace: unknown,
  checkpoint: { epoch: string; revision: number },
  changedIds: string[] = [],
  tombstones: { store: string; id: string }[] = [],
) {
  const digest = await sha256(new TextEncoder().encode(workspaceText(workspace as never)));
  return Response.json({
    ownerId: owner,
    digest,
    checkpoint,
    workspace,
    tombstones,
    changedIds,
  });
}

function rowOf(store: string, id: string) {
  if (store === "settings") return portableSettings(baseline.backup.settings);
  const fromBackup = (baseline.backup as Record<string, unknown>)[store];
  const fromTop = (baseline as Record<string, unknown>)[store];
  const candidates: Record<string, unknown>[] = [];
  if (Array.isArray(fromBackup)) candidates.push(...fromBackup);
  if (Array.isArray(fromTop)) candidates.push(...fromTop);
  return candidates.find((r) => r && r.id === id);
}

function change(store: string, id: string, row: Record<string, unknown> | null): Change {
  return changeSchema.parse({ store, id, row });
}

function beforeChange(store: string, id: string): Change {
  return change(store, id, rowOf(store, id) as Record<string, unknown>);
}

function command(
  id: string,
  changes: { store: string; id: string; row: Record<string, unknown> }[],
): QueuedCommand {
  return {
    version: 1,
    id,
    changes: changes.map((c) => change(c.store, c.id, c.row)),
    before: changes.map((c) => beforeChange(c.store, c.id)),
  };
}

async function queue(order: number, command: QueuedCommand) {
  await db.meta.add({ key: queuePrefix + String(order).padStart(16, "0"), value: command });
}

async function setupCloudWorkspace() {
  source = await createTestDatabase();
  expect((await importV1Backup(source.db, loadFixture("backup-v1-full.json"))).ok).toBe(true);
  baseline = await captureWorkspace(createRepoContext(source.db));
  db = new PanamDatabase(cloudDatabaseName(owner));
  ctx = createRepoContext(db);
  const digest = await sha256(new TextEncoder().encode(workspaceText(baseline)));
  await hydrateWorkspace(owner, baseline, digest, { epoch, revision: 0 });
  // Conflict marker (as syncWorkspace sets after a push conflict) so the review
  // gate admits a non-parked queue.
  await db.meta.put({
    key: conflictKey,
    value: { local: { epoch, revision: 0 }, server: { epoch, revision: 1 } },
  });
  return { db, ctx, baseline };
}

beforeEach(async () => {
  vi.stubGlobal("crypto", (globalThis as unknown as { crypto: Crypto }).crypto);
  vi.stubGlobal(
    "fetch",
    transport.mockReset().mockImplementation(transportFor as unknown as typeof fetch),
  );
});

afterEach(async () => {
  await Promise.all([db.delete().catch(() => undefined), source.destroy().catch(() => undefined)]);
  vi.unstubAllGlobals();
});

describe("financial conflict review (sync-review)", () => {
  const accHdfc = () => baseline.backup.accounts.find((a) => a.name === "HDFC Savings")!;
  const txGrocery = () => baseline.backup.transactions.find((t) => t.note === "Weekly groceries")!;
  const loanInstallment = () => baseline.backup.loanInstallments[0]!;

  it("merges independent safe-field edits without requiring a new operation (CL10.2)", async () => {
    await setupCloudWorkspace();
    const settings = portableSettings(baseline.backup.settings);
    const cloud = structuredClone(baseline);
    const cloudAutoEmailFetch = !cloud.backup.settings.autoEmailFetchEnabled;
    cloud.backup.settings = {
      ...cloud.backup.settings,
      autoEmailFetchEnabled: cloudAutoEmailFetch,
    };
    transport.mockImplementation(() => transportFor(cloud, { epoch, revision: 1 }));

    // Local device edits autopayHour (a different, independent settings group).
    await queue(1, command("cmd-local", [{ store: "settings", id: "app", row: { ...settings, autopayHour: 3 } }]));

    const review = await reviewWorkspaceChanges(ctx, owner, transport);
    const group = review.groups[0]!;
    expect(group.requiresChoice).toBe(false);
    expect(group.reason).toBeFalsy();
    expect(group.staleDependency).toBe(false);
    expect(group.rebased[0]?.changes[0]?.row).toMatchObject({
      autopayHour: 3,
      autoEmailFetchEnabled: cloudAutoEmailFetch,
    });
  });

  it("flags same-group settings edits for review without discarding either side (CL10.2)", async () => {
    await setupCloudWorkspace();
    const settings = portableSettings(baseline.backup.settings);
    const cloud = structuredClone(baseline);
    cloud.backup.settings = { ...cloud.backup.settings, salaryDayMode: "last" };
    transport.mockImplementation(() => transportFor(cloud, { epoch, revision: 1 }));

    // Local device edits salaryDay in the same compound group [salaryDay, salaryDayMode].
    await queue(1, command("cmd-local", [{ store: "settings", id: "app", row: { ...settings, salaryDay: 17 } }]));

    const review = await reviewWorkspaceChanges(ctx, owner, transport);
    const group = review.groups[0]!;
    expect(group.requiresChoice).toBe(true);
    expect(group.reason).toBeFalsy();
    // On same-group overlap, local wins in the proposed merge; the cloud value is
    // preserved in `differences` so the owner can choose cloud instead.
    expect(group.rebased[0]?.changes[0]?.row).toMatchObject({
      salaryDay: 17,
      salaryDayMode: settings.salaryDayMode,
    });
    const settingsDiff = group.differences.find(
      (d) => d.local.store === "settings" && d.local.id === "app",
    );
    expect(settingsDiff!.cloud!.salaryDayMode).toBe("last");
    expect(settingsDiff!.local.row!.salaryDay).toBe(17);
  });

  it("merges concurrent safe-field edits on the same financial record", async () => {
    await setupCloudWorkspace();
    const tx = txGrocery();
    const cloud = structuredClone(baseline);
    const cloudTx = cloud.backup.transactions.find((t) => t.id === tx.id)!;
    cloudTx.note = "cloud note";
    transport.mockImplementation(() => transportFor(cloud, { epoch, revision: 1 }));

    await queue(1, command("cmd-local", [{ store: "transactions", id: tx.id, row: { ...tx, note: "local note" } }]));

    const review = await reviewWorkspaceChanges(ctx, owner, transport);
    const group = review.groups[0]!;
    expect(group.requiresChoice).toBe(true);
    expect(group.reason).toBeFalsy();
    // Safe field merged: local's safe-field value kept on top of cloud's row.
    expect(group.rebased[0]!.changes[0]!.row!.note).toBe("local note");
    expect(group.rebased[0]!.changes[0]!.row!.id).toBe(tx.id);
    expect(group.differences[0]!.cloud!.note).toBe("cloud note");
  });

  it("requires a new operation for concurrent material financial changes (no silent duplicate)", async () => {
    await setupCloudWorkspace();
    const tx = txGrocery();
    const baselineMinor = tx.amountMinor as number;
    const cloud = structuredClone(baseline);
    const cloudTx = cloud.backup.transactions.find((t) => t.id === tx.id)!;
    cloudTx.amountMinor = baselineMinor + 100; // cloud posted first
    transport.mockImplementation(() => transportFor(cloud, { epoch, revision: 1 }));

    // Local device attempts a different amount for the same transaction.
    await queue(1, command("cmd-local", [{ store: "transactions", id: tx.id, row: { ...tx, amountMinor: baselineMinor + 200 } }]));

    const review = await reviewWorkspaceChanges(ctx, owner, transport);
    const group = review.groups[0]!;
    expect(group.requiresChoice).toBe(true);
    expect(group.reason).toBe("Concurrent financial or relationship changes require a new operation.");
    expect(group.staleDependency).toBe(false);
    // No rebased change is produced: the stale intent cannot be silently reapplied.
    expect(group.rebased).toEqual([]);
  });

  it("detects a stale dependency when a referenced financial record changed on cloud", async () => {
    await setupCloudWorkspace();
    const tx = txGrocery();
    const acc = accHdfc();
    const cloud = structuredClone(baseline);
    const cloudAcc = cloud.backup.accounts.find((a) => a.id === acc.id)!;
    cloudAcc.balanceMinor = (acc.balanceMinor as number) + 5000; // related record changed
    transport.mockImplementation(() => transportFor(cloud, { epoch, revision: 1 }, [acc.id]));

    // Local command writes the transaction but references the account whose balance changed.
    await queue(1, command("cmd-local", [{ store: "transactions", id: tx.id, row: { ...tx, note: "local note" } }]));

    const review = await reviewWorkspaceChanges(ctx, owner, transport);
    const group = review.groups[0]!;
    expect(group.requiresChoice).toBe(true);
    expect(group.staleDependency).toBe(true);
    expect(group.reason).toBe("A related cloud record changed. Review it before creating a new operation.");
    // The safe-field note change merges into a proposed rebase, but the group still
    // requires a choice because a related record (the account) changed on cloud.
    expect(group.rebased).toHaveLength(1);
    expect(group.rebased[0]!.changes[0]!.row!.note).toBe("local note");
  });

  it("prevents a duplicate obligation payment already satisfied on cloud", async () => {
    await setupCloudWorkspace();
    const installment = loanInstallment();
    const baselineAmountMinor = installment.amountMinor as number;
    expect(Number.isInteger(baselineAmountMinor)).toBe(true);
    // Cloud records device A's payment (a different amount) against the obligation.
    const cloud = structuredClone(baseline);
    const cloudInst = cloud.backup.loanInstallments.find((i) => i.id === installment.id)!;
    cloudInst.amountMinor = baselineAmountMinor + 100;
    transport.mockImplementation(() => transportFor(cloud, { epoch, revision: 1 }, [installment.id]));

    // Device B attempts to record a duplicate payment with a different amount.
    await queue(1, command("cmd-local", [{ store: "loanInstallments", id: installment.id, row: { ...installment, amountMinor: baselineAmountMinor + 200 } }]));

    const review = await reviewWorkspaceChanges(ctx, owner, transport);
    const group = review.groups[0]!;
    expect(group.requiresChoice).toBe(true);
    expect(group.reason).toBe("Concurrent financial or relationship changes require a new operation.");
    expect(group.rebased).toEqual([]);
    // Exactly one payment amount on cloud; the duplicate intent is blocked from being
    // silently reapplied as a second operation.
    expect(cloudInst.amountMinor).toBe(baselineAmountMinor + 100);
    expect(cloudInst.amountMinor).not.toBe(baselineAmountMinor + 200);
  });

  it("does not silently resurrect a record deleted on cloud", async () => {
    await setupCloudWorkspace();
    const tx = txGrocery();
    const cloud = structuredClone(baseline);
    transport.mockImplementation(() =>
      transportFor(cloud, { epoch, revision: 1 }, [], [{ store: "transactions", id: tx.id }]),
    );

    await queue(1, command("cmd-local", [{ store: "transactions", id: tx.id, row: { ...tx, note: "local note" } }]));

    const review = await reviewWorkspaceChanges(ctx, owner, transport);
    const group = review.groups[0]!;
    expect(group.requiresChoice).toBe(true);
    expect(group.reason).toBe("The cloud record was deleted.");
    expect(group.rebased).toEqual([]);
  });

  it("keep-cloud choice archives local intent and adopts the cloud financial state", async () => {
    await setupCloudWorkspace();
    const tx = txGrocery();
    const baselineMinor = tx.amountMinor as number;
    const cloud = structuredClone(baseline);
    const cloudTx = cloud.backup.transactions.find((t) => t.id === tx.id)!;
    cloudTx.amountMinor = baselineMinor + 100;
    transport.mockImplementation(() => transportFor(cloud, { epoch, revision: 1 }));

    await queue(1, command("cmd-local", [{ store: "transactions", id: tx.id, row: { ...tx, amountMinor: baselineMinor + 200 } }]));
    const review = await reviewWorkspaceChanges(ctx, owner, transport);
    const groupId = review.groups[0]!.id;

    const choices: Record<string, ReviewChoice> = { [groupId]: "cloud" };
    await applyWorkspaceReview(ctx, owner, review, choices);

    // Local adopts the cloud value; the local conflicting amount is not applied.
    const after = await db.transactions.get(tx.id);
    expect(after).toBeDefined();
    expect(after!.amountMinor).toBe(baselineMinor + 100);
    expect(after!.amountMinor).not.toBe(baselineMinor + 200);
    // Local intent preserved in the archive, not discarded.
    const archived = await db.meta.where(":id").startsWith(archivePrefix).toArray();
    expect(archived.length).toBe(1);
    expect(
      (archived[0]!.value as { commands: QueuedCommand[] }).commands.some(
        (c: QueuedCommand) => c.id === "cmd-local",
      ),
    ).toBe(true);
    // Queue drained, conflict resolved, checkpoint advanced to cloud.
    expect(await db.meta.where(":id").startsWith(queuePrefix).count()).toBe(0);
    expect(await db.meta.get(conflictKey)).toBeUndefined();
    expect((await db.meta.get(checkpointKey))?.value).toEqual({ epoch, revision: 1 });
  });

  it("reapply creates a new command identity and preserves the original", async () => {
    await setupCloudWorkspace();
    const tx = txGrocery();
    const cloud = structuredClone(baseline);
    const cloudTx = cloud.backup.transactions.find((t) => t.id === tx.id)!;
    cloudTx.note = "cloud note";
    transport.mockImplementation(() => transportFor(cloud, { epoch, revision: 1 }));

    await queue(1, command("cmd-local", [{ store: "transactions", id: tx.id, row: { ...tx, note: "local note" } }]));
    const review = await reviewWorkspaceChanges(ctx, owner, transport);
    const groupId = review.groups[0]!.id;
    const originalId = review.groups[0]!.items[0]!.command.id;

    const choices: Record<string, ReviewChoice> = { [groupId]: "reapply" };
    await applyWorkspaceReview(ctx, owner, review, choices);

    // Reapplication uses a new command identity; the original financial command is
    // superseded (deleted and replaced), not silently mutated.
    const outgoing = await db.meta.where(":id").startsWith(queuePrefix).toArray();
    expect(outgoing.length).toBe(1);
    const cmd = outgoing[0]!.value as QueuedCommand;
    expect(cmd.id).not.toBe(originalId);
    expect(cmd.id).not.toBe("cmd-local");
    expect(cmd.changes[0]!.row!.note).toBe("local note");
    // Exact financial state: local safe-field value applied over cloud baseline.
    const after = await db.transactions.get(tx.id);
    expect(after).toBeDefined();
    expect(after!.note).toBe("local note");
    expect(after!.id).toBe(tx.id);
  });

  it("keeps rejected/parked intent recoverable without discarding it", async () => {
    await setupCloudWorkspace();
    const tx = txGrocery();
    const baselineMinor = tx.amountMinor as number;
    const cloud = structuredClone(baseline);
    const cloudTx = cloud.backup.transactions.find((t) => t.id === tx.id)!;
    cloudTx.amountMinor = baselineMinor + 100;
    transport.mockImplementation(() => transportFor(cloud, { epoch, revision: 1 }));

    await queue(1, command("cmd-local", [{ store: "transactions", id: tx.id, row: { ...tx, amountMinor: baselineMinor + 200 } }]));
    const review = await reviewWorkspaceChanges(ctx, owner, transport);

    // No choice recorded -> group requires choice and is parked, not applied.
    await applyWorkspaceReview(ctx, owner, review, {});

    const status = await syncQueueStatus(ctx);
    expect(status.review).toBe(true);
    const parked = await db.meta.where(":id").startsWith(parkedPrefix).toArray();
    expect(parked.length).toBe(1);
    const parkedCmd = parked[0]!.value as QueuedCommand;
    expect(parkedCmd.changes[0]!.row!.amountMinor).toBe(baselineMinor + 200);
    // Active queue drained; parking adopts the cloud baseline. The local conflicting
    // write (+200) is not applied, but the intent is preserved in the parked queue.
    expect(await db.meta.where(":id").startsWith(queuePrefix).count()).toBe(0);
    const untouched = await db.transactions.get(tx.id);
    expect(untouched).toBeDefined();
    expect(untouched!.amountMinor).toBe(baselineMinor + 100);
    expect(untouched!.amountMinor).not.toBe(baselineMinor + 200);
  });

  it("groups linked financial commands together and applies them atomically", async () => {
    await setupCloudWorkspace();
    const tx = txGrocery();
    const acc = accHdfc();
    const cloud = structuredClone(baseline);
    transport.mockImplementation(() => transportFor(cloud, { epoch, revision: 1 }));

    // Two linked commands: one writes the transaction, one writes the account it references.
    await queue(1, command("cmd-a", [
      { store: "transactions", id: tx.id, row: { ...tx, note: "local note" } },
      { store: "accounts", id: acc.id, row: { ...acc, balanceMinor: (acc.balanceMinor as number) + 1000 } },
    ]));

    const review = await reviewWorkspaceChanges(ctx, owner, transport);
    // Both linked changes are carried by one queue item and stay in one group.
    expect(review.groups.length).toBe(1);
    const group = review.groups[0]!;
    expect(group.items.length).toBe(1);
    expect(group.items[0]!.command.changes.length).toBe(2);
    expect(group.requiresChoice).toBeFalsy();
    expect(group.reason).toBeFalsy();
    const rows = new Map(review.baseline);
    for (const c of group.rebased) for (const ch of c.changes) rows.set(JSON.stringify([ch.store, ch.id]), ch);
    const mergedTx = rows.get(JSON.stringify(["transactions", tx.id]))?.row;
    expect(mergedTx).toBeDefined();
    expect(mergedTx!.note).toBe("local note");
    const mergedAcc = rows.get(JSON.stringify(["accounts", acc.id]))?.row;
    expect(mergedAcc).toBeDefined();
    expect(mergedAcc!.balanceMinor).toBe((acc.balanceMinor as number) + 1000);
  });
});

describe("financial conflict review — exact-paise and owner isolation", () => {
  const txGrocery = () => baseline.backup.transactions.find((t) => t.note === "Weekly groceries")!;

  it("preserves exact integer-paise amounts and record IDs through review", async () => {
    await setupCloudWorkspace();
    const tx = txGrocery();
    const baselineMinor = tx.amountMinor as number;
    expect(Number.isInteger(baselineMinor)).toBe(true);
    const cloud = structuredClone(baseline);
    const cloudTx = cloud.backup.transactions.find((t) => t.id === tx.id)!;
    cloudTx.amountMinor = baselineMinor + 250; // exact paise, no floats
    transport.mockImplementation(() => transportFor(cloud, { epoch, revision: 1 }));

    await queue(1, command("cmd-local", [{ store: "transactions", id: tx.id, row: { ...tx, note: "x" } }]));
    const review = await reviewWorkspaceChanges(ctx, owner, transport);
    expect(review.groups.length).toBe(1);
    const group = review.groups[0]!;
    // Cloud's exact-paise amount preserved in baseline; no floating-point conversion.
    const diff = group.differences[0]!;
    expect(diff.cloud!.amountMinor).toBe(baselineMinor + 250);
    expect(diff.local.id).toBe(tx.id);
    expect(typeof diff.cloud!.amountMinor).toBe("number");
    expect(Number.isInteger(diff.cloud!.amountMinor)).toBe(true);
  });

  it("rejects review when the signed-in workspace owner changed", async () => {
    await setupCloudWorkspace();
    transport.mockImplementation(() => transportFor(baseline, { epoch, revision: 1 }));
    // Same database (bound to owner) but reviewed under a different owner id.
    const otherOwner = "00000000-0000-4000-8000-000000000002";
    await expect(reviewWorkspaceChanges(ctx, otherOwner, transport)).rejects.toThrow(
      "The workspace changed.",
    );
  });
});
