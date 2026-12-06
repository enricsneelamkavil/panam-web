/**
 * Integrity checks — `09` §6.5, `10` Phase 2 acceptance: "duplicate
 * prevention", "unknown-ID resolution" (orphan side).
 */

import { describe, expect, it, vi } from "vitest";

import type { PanamDatabase } from "@/data/db/schema";
import { withTestDatabase } from "@/data/testing/harness";

import { accountsRepository } from "./accounts";
import { findDuplicateIds, findDuplicateKeys, runIntegrityCheck, scanOrphans } from "./integrity";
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

  it("Checkpoint 2D: scanOrphans reads each table once; equivalent findings on corrupt data", async () => {
    await withTestDatabase(async (db) => {
      const ctx = ctxFor(db);
      const accounts = accountsRepository(ctx);
      const bank = await accounts.create({ name: "Bank", type: "bank", balanceMinor: 0 });
      // build a valid paid recurring occurrence linked to a real transaction
      const transactions = transactionsRepository(ctx);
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
      await db.recurringPayments.put({
        id: "rp",
        name: "x",
        expectedAmountMinor: 100,
        cadence: "monthly",
        startDate: "2026-01-01",
        isSubscription: false,
        isActive: true,
        autopayEnabled: false,
        isIncome: false,
        isPaused: false,
        createdAt: NOW,
        updatedAt: NOW,
        deviceId: "t",
      });
      await db.recurringOccurrences.put({
        id: "ro",
        parentId: "rp",
        dueDate: "2026-12-01",
        expectedAmountMinor: 100,
        isPaid: true,
        paidDate: "2026-12-01",
        isBounced: false,
        linkedTransactionId: tx.id,
        createdAt: NOW,
        updatedAt: NOW,
        deviceId: "t",
      });

      // inject orphans across several FKs + an event source
      await db.transactions.put({
        id: "tx-orphan-acct",
        amountMinor: 1,
        occurredAt: NOW,
        localDate: "2026-12-01",
        note: "",
        type: "expense",
        accountId: "ghost",
        isSplit: false,
        isLendingRepayment: false,
        isCardPaymentSettlement: false,
        createdAt: NOW,
        updatedAt: NOW,
        deviceId: "t",
      });
      await db.recurringOccurrences.put({
        id: "ro2",
        parentId: "ghost-rp",
        dueDate: "2026-12-01",
        expectedAmountMinor: 1,
        isPaid: true,
        isBounced: false,
        linkedTransactionId: "ghost-tx",
        createdAt: NOW,
        updatedAt: NOW,
        deviceId: "t",
      });
      await db.events.put({
        id: "stray",
        type: "expense",
        amountMinor: 1,
        occurredAt: NOW,
        localDate: "2026-12-01",
        note: "",
        isSplit: false,
        sourceType: "transaction",
        sourceId: "nope",
        tokens: [],
        createdAt: NOW,
        updatedAt: NOW,
        deviceId: "t",
      });

      const reads: Record<string, number> = {};
      const origTable = db.table.bind(db);
      const spy = vi.spyOn(db, "table").mockImplementation((name: string, ...rest: unknown[]) => {
        // count table reads; only count toArray calls on returned table
        const table = (
          origTable as (n: string, ...r: unknown[]) => { toArray: () => Promise<unknown[]> }
        )(name, ...rest);
        const origToArray = table.toArray.bind(table);
        table.toArray = () => {
          reads[name] = (reads[name] ?? 0) + 1;
          return origToArray();
        };
        return table as ReturnType<typeof db.table>;
      });

      const orphans = await scanOrphans(db);
      spy.mockRestore();

      // equivalent findings: all injected orphans found; valid rows not flagged
      expect(
        orphans.some(
          (o) => o.table === "transactions" && o.field === "accountId" && o.targetId === "ghost",
        ),
      ).toBe(true);
      expect(
        orphans.some(
          (o) =>
            o.table === "recurringOccurrences" &&
            o.field === "parentId" &&
            o.targetId === "ghost-rp",
        ),
      ).toBe(true);
      expect(
        orphans.some(
          (o) =>
            o.table === "recurringOccurrences" &&
            o.field === "linkedTransactionId" &&
            o.targetId === "ghost-tx",
        ),
      ).toBe(true);
      expect(
        orphans.some(
          (o) => o.table === "events" && o.field === "sourceId" && o.targetId === "nope",
        ),
      ).toBe(true);
      expect(orphans.some((o) => o.targetId === tx.id)).toBe(false); // valid link not flagged
      // no repeated reads: transactions read once, events once
      expect(reads["transactions"] ?? 0).toBe(1);
      expect(reads["events"] ?? 0).toBe(1);
      // read-only: nothing repaired
      expect((await db.transactions.get("tx-orphan-acct"))!.accountId).toBe("ghost");
      expect((await db.recurringOccurrences.get("ro2"))!.linkedTransactionId).toBe("ghost-tx");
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
