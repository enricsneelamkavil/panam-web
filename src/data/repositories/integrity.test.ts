/**
 * Integrity checks — `09` §6.5, `10` Phase 2 acceptance: "duplicate
 * prevention", "unknown-ID resolution" (orphan side).
 */

import { describe, expect, it } from "vitest";

import type { PanamDatabase } from "@/data/db/schema";
import { withTestDatabase } from "@/data/testing/harness";

import { accountsRepository } from "./accounts";
import {
  findDuplicateIds,
  findDuplicateKeys,
  runIntegrityCheck,
  scanOrphans,
} from "./integrity";
import { createRepoContext, type RepoContext } from "./run";
import { transactionsRepository } from "./transactions";

const NOW = 1_772_000_000_000;

function ctxFor(db: PanamDatabase): RepoContext {
  return createRepoContext(db, { now: () => NOW, deviceId: "test-device" });
}

describe("duplicate scanners", () => {
  it("findDuplicateIds counts repeated primary keys", () => {
    expect(findDuplicateIds([{ id: "a" }, { id: "b" }, { id: "a" }, { id: "a" }])).toEqual([
      { table: "backup", id: "a", count: 3 },
    ]);
    expect(findDuplicateIds([{ id: "a" }, { id: "b" }])).toEqual([]);
    // Non-string keys are ignored rather than crashing.
    expect(findDuplicateIds([{ id: 1 }, { id: null }, {}])).toEqual([]);
  });

  it("findDuplicateKeys works on any key function", () => {
    const rows = [
      { backupID: "x", name: "one" },
      { backupID: "y", name: "two" },
      { backupID: "x", name: "three" },
    ];
    expect(findDuplicateKeys(rows, (row) => row.backupID, "accounts")).toEqual([
      { table: "accounts", id: "x", count: 2 },
    ]);
    expect(findDuplicateKeys(rows, (row) => row.name, "accounts")).toEqual([]);
  });
});

describe("runIntegrityCheck", () => {
  it("flags an orphaned foreign key", async () => {
    await withTestDatabase(async (db) => {
      const ctx = ctxFor(db);
      // A row pointing at an account that does not exist (unknown-ID import).
      await transactionsRepository(ctx).put({
        id: "tx-orphan",
        amountMinor: 100,
        occurredAt: NOW,
        localDate: "2026-12-01",
        note: "",
        type: "expense",
        accountId: "ghost-account",
        isSplit: false,
        isLendingRepayment: false,
        isCardPaymentSettlement: false,
        createdAt: NOW,
        updatedAt: NOW,
        deviceId: "import",
      });

      const orphans = await scanOrphans(db);
      expect(orphans).toEqual([
        {
          table: "transactions",
          rowId: "tx-orphan",
          field: "accountId",
          targetTable: "accounts",
          targetId: "ghost-account",
        },
      ]);

      const report = await runIntegrityCheck(ctx);
      expect(report.orphans).toHaveLength(1);
      expect(report.ok).toBe(false);
    });
  });

  it("flags negative and non-finite money values", async () => {
    await withTestDatabase(async (db) => {
      const ctx = ctxFor(db);
      await db.lendingEntries.put({
        id: "lend-bad",
        amountMinor: -500,
        occurredAt: NOW,
        localDate: "2026-12-01",
        note: "",
        kind: "lent",
        createdAt: NOW,
        updatedAt: NOW,
        deviceId: "import",
      });

      const report = await runIntegrityCheck(ctx);
      expect(report.amountProblems).toEqual([
        { table: "lendingEntries", rowId: "lend-bad", field: "amountMinor", value: -500 },
      ]);
      expect(report.ok).toBe(false);
    });
  });

  it("detects events drift in both directions", async () => {
    await withTestDatabase(async (db) => {
      const ctx = ctxFor(db);
      const accounts = accountsRepository(ctx);
      const transactions = transactionsRepository(ctx);
      const bank = await accounts.create({ name: "Bank", type: "bank", balanceMinor: 0 });
      const tx = await transactions.create({
        amountMinor: 100,
        occurredAt: NOW,
        localDate: "2026-12-01",
        note: "",
        type: "expense",
        accountId: bank.id,
        isSplit: false,
        isLendingRepayment: false,
        isCardPaymentSettlement: false,
      });

      expect((await runIntegrityCheck(ctx)).eventsDrift).toEqual({ missing: [], extra: [] });

      // Extra: an event whose source never projected.
      await db.events.put({
        id: "stray",
        type: "expense",
        amountMinor: 1,
        occurredAt: NOW,
        localDate: "2026-12-01",
        note: "",
        isSplit: false,
        sourceType: "transaction",
        sourceId: "no-such-tx",
        tokens: [],
        createdAt: NOW,
        updatedAt: NOW,
        deviceId: "test",
      });
      // Missing: the real event deleted.
      const [real] = await db.events.where("sourceId").equals(tx.id).toArray();
      if (!real) throw new Error("expected the transaction event");
      await db.events.delete(real.id);

      const report = await runIntegrityCheck(ctx);
      expect(report.eventsDrift.missing).toEqual([`transaction:${tx.id}`]);
      expect(report.eventsDrift.extra).toEqual(["transaction:no-such-tx"]);
      expect(report.ok).toBe(false);
    });
  });

  it("reports balance diffs without failing the check", async () => {
    await withTestDatabase(async (db) => {
      const ctx = ctxFor(db);
      const accounts = accountsRepository(ctx);
      const bank = await accounts.create({ name: "Bank", type: "bank", balanceMinor: 100_000 });

      // The user typed a balance by hand (iOS AddEditAccountView): stored
      // balance differs from a from-zero recomputation by exactly that amount.
      await db.accounts.put({ ...bank, balanceMinor: 123_456 });

      const report = await runIntegrityCheck(ctx);
      expect(report.balanceDiffs).toEqual([
        {
          accountId: bank.id,
          name: "Bank",
          storedMinor: 123_456,
          recomputedMinor: 0,
          diffMinor: 123_456,
        },
      ]);
      // Balance diffs are a preview on /health, never a failure.
      expect(report.ok).toBe(true);
    });
  });

  it("passes on a healthy database", async () => {
    await withTestDatabase(async (db) => {
      const ctx = ctxFor(db);
      const accounts = accountsRepository(ctx);
      const transactions = transactionsRepository(ctx);
      const bank = await accounts.create({ name: "Bank", type: "bank", balanceMinor: 0 });
      await transactions.create({
        amountMinor: 100,
        occurredAt: NOW,
        localDate: "2026-12-01",
        note: "",
        type: "income",
        accountId: bank.id,
        isSplit: false,
        isLendingRepayment: false,
        isCardPaymentSettlement: false,
      });

      const report = await runIntegrityCheck(ctx);
      expect(report).toMatchObject({
        orphans: [],
        duplicateIds: [],
        amountProblems: [],
        eventsDrift: { missing: [], extra: [] },
        ok: true,
      });
      // Recomputing the balance from transactions matches what create wrote.
      expect(report.balanceDiffs).toEqual([]);
    });
  });
});
