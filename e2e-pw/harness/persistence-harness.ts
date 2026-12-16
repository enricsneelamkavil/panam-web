/**
 * Checkpoint 2D Task 2 — ISOLATED TEST-ONLY browser harness.
 * NOT production; NOT in app `src`; NOT a production route/bundle. Imports and
 * executes the REAL production persistence modules against native IndexedDB.
 * No duplicated persistence/restoration logic. No new dependencies.
 */
import { secretsService } from "../../src/data/secrets/aes";
import { openDatabase, deleteDatabase } from "../../src/data/db/open";
import { createRepoContext } from "../../src/data/repositories/run";
import { transactionsRepository } from "../../src/data/repositories/transactions";
import { accountsRepository } from "../../src/data/repositories/accounts";
import { restoreBackup, snapshotDatabase } from "../../src/data/backup/restore";
import { applyParsedBackup } from "../../src/data/backup/import";
import { exportV2Backup, parseV2Backup } from "../../src/data/backup/v2";
import {
  runIntegrityCheck,
  scanOrphans,
  scanAmounts,
  scanEventsDrift,
  recalculateBalances,
} from "../../src/data/repositories/integrity";
import { rebuildEvents } from "../../src/data/repositories/events";
import type { PanamDatabase } from "../../src/data/db/schema";
import type { Transaction } from "../../src/domain/models/entities";

import { captureWorkspace, hydrateWorkspace } from "../../src/data/repositories/cloud-workspace";
import { unitOfWorkFor } from "../../src/data/repositories/unit-of-work";
import { syncWorkspace } from "../../src/data/repositories/workspace-sync";
import {
  reviewWorkspaceChanges,
  applyWorkspaceReview,
} from "../../src/data/repositories/sync-review";
import { recordCardPayment } from "../../src/data/repositories/card-payment-commands";
import { recordRecurringPayment } from "../../src/data/repositories/linked-payments";
import { seedLegacyAppLockPassphrase } from "../../src/data/testing/app-lock";
import { enrollLocalAppLock } from "../../src/data/repositories/app-lock";
import { jobRunsRepository } from "../../src/data/repositories/job-runs";
import {
  downloadedWorkspaceSelected,
  legacyWorkspaceOwner,
} from "../../src/data/repositories/local-workspace";

const NOW = Date.UTC(2025, 0, 1);

async function openDb(name: string): Promise<PanamDatabase> {
  const opened = await openDatabase({ name });
  if (!opened.ok) throw new Error("openDatabase failed: " + opened.error.message);
  return opened.value.db;
}

export const api = {
  secretsService,
  unitOfWorkFor,
  captureWorkspace,
  hydrateWorkspace,
  syncWorkspace,
  reviewWorkspaceChanges,
  applyWorkspaceReview,
  recordCardPayment,
  recordRecurringPayment,
  downloadedWorkspaceSelected,
  legacyWorkspaceOwner,
  seedLegacyAppLockPassphrase,
  enrollLocalAppLock,
  jobRunsRepository,
  async open(name: string) {
    return openDb(name);
  },
  async closeDelete(db: PanamDatabase, name: string) {
    db.close();
    await deleteDatabase(name);
  },
  async reset(name: string): Promise<PanamDatabase> {
    try {
      await deleteDatabase(name);
    } catch {
      /* */
    }
    return openDb(name);
  },

  async seedBank(db: PanamDatabase, id = "bank-1", balanceMinor = 100_000): Promise<string> {
    await accountsRepository(createRepoContext(db, { now: () => NOW, deviceId: "pw" })).create({
      name: id,
      type: "bank",
      balanceMinor,
    });
    // ensure stable id
    const a = (await db.accounts.toArray())[0]!;
    return a.id;
  },

  /** REAL production `restoreBackup`. */
  async restore(
    db: PanamDatabase,
    backup: unknown,
    verifyAfter?: (d: PanamDatabase) => Promise<void> | void,
  ) {
    const r = await restoreBackup(db, backup, {
      now: () => NOW,
      deviceId: "pw",
      ...(verifyAfter ? { verifyAfter } : {}),
    });
    return r.ok ? { ok: true as const, value: r.value } : { ok: false as const, error: r.error };
  },

  /** REAL production `applyParsedBackup` (atomic). */
  async apply(db: PanamDatabase, backup: unknown) {
    const parsed = parseV2Backup(backup);
    if (!parsed.ok) return { ok: false as const, error: parsed.error };
    const r = await applyParsedBackup(
      db,
      { version: 2, data: parsed.value },
      { now: () => NOW, deviceId: "pw" },
    );
    return r.ok ? { ok: true as const } : { ok: false as const, error: r.error };
  },

  async exportV2(db: PanamDatabase): Promise<unknown> {
    return JSON.parse(await exportV2Backup(db, { now: NOW, deviceId: "pw" }));
  },
  async parseV2(backup: unknown) {
    const r = parseV2Backup(backup);
    return r.ok ? { ok: true as const } : { ok: false as const, error: r.error };
  },

  /** REAL production repository write. */
  async createTx(db: PanamDatabase, draft: Record<string, unknown>): Promise<string> {
    const tx = await transactionsRepository(
      createRepoContext(db, { now: () => NOW, deviceId: "pw" }),
    ).create(draft as never);
    return tx.id;
  },

  /** REAL production repository update (reverse old + apply new). */
  async updateTx(db: PanamDatabase, id: string, patch: Partial<Transaction>) {
    return transactionsRepository(createRepoContext(db, { now: () => NOW, deviceId: "pw" })).update(
      id,
      patch,
    );
  },

  /** REAL production repository delete (reverse + cascade + nullify). */
  async removeTx(db: PanamDatabase, id: string): Promise<boolean> {
    return transactionsRepository(createRepoContext(db, { now: () => NOW, deviceId: "pw" })).remove(
      id,
    );
  },

  async snapshot(db: PanamDatabase) {
    return snapshotDatabase(db);
  },
  async integrity(db: PanamDatabase) {
    return runIntegrityCheck(createRepoContext(db, { now: () => NOW, deviceId: "pw" }));
  },
  async scanOrphans(db: PanamDatabase) {
    return scanOrphans(db);
  },
  async scanAmounts(db: PanamDatabase) {
    return scanAmounts(db);
  },
  async scanEventsDrift(db: PanamDatabase) {
    return scanEventsDrift(createRepoContext(db, { now: () => NOW, deviceId: "pw" }));
  },
  async recalculateBalances(db: PanamDatabase) {
    return recalculateBalances(db);
  },
  async rebuildEvents(db: PanamDatabase) {
    return rebuildEvents(createRepoContext(db, { now: () => NOW, deviceId: "pw" }));
  },

  async balance(db: PanamDatabase, id: string): Promise<number> {
    return (await db.accounts.get(id))?.balanceMinor ?? Number.NaN;
  },
  async txCount(db: PanamDatabase): Promise<number> {
    return db.transactions.count();
  },
  async eventCount(db: PanamDatabase): Promise<number> {
    return db.events.count();
  },
};

declare global {
  interface Window {
    PanamBench?: typeof api;
  }
}

if (typeof window !== "undefined") window.PanamBench = api;
