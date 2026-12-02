/**
 * Restore atomicity + rollback + financial integrity — D-07, `09` §6.5,
 * `10` Phase 2 acceptance ("atomic restore and rollback", "killing the tab
 * mid-import leaves no partial data", "corrupt backup rejected without
 * touching existing data", "financial totals before and after restoration").
 *
 * NOTE (Checkpoint 2A): **`fake-indexeddb` SIMULATED transaction-abort**
 * tests. A "mid-apply abort" is triggered by a throwing progress callback /
 * throwing `verifyAfter`, and asserts Dexie transaction rollback + snapshot
 * re-import. **This does NOT prove real-browser tab-termination recovery.**
 * No claim is made that killing a browser tab mid-restore is proven here;
 * that needs an actual-browser test (out of scope for this checkpoint).
 */
import { describe, expect, it } from "vitest";

import type { PanamDatabase } from "@/data/db/schema";
import type { Account, Transaction } from "@/domain/models/entities";
import { flowTotals, netWorthBreakdown } from "@/domain/services/aggregation";
import { withTestDatabase } from "@/data/testing/harness";

import { snapshotDatabase } from "./restore";
import { exportV2Backup } from "./v2";
import { exportV1Backup } from "./v1-export";
import { importV1Backup, importV2Backup, restoreBackup } from "./restore";

const NOW = 1_772_000_000_000;

/* ----------------------------- helpers ----------------------------- */

async function seedBankAndSpending(db: PanamDatabase) {
  await db.accounts.put({
    id: "bank-1",
    name: "Bank",
    type: "bank",
    balanceMinor: 100_000,
    createdAt: NOW,
    updatedAt: NOW,
    deviceId: "test",
  });
  await db.transactions.put({
    id: "tx-income",
    amountMinor: 50_000,
    occurredAt: NOW,
    localDate: "2026-12-01",
    note: "salary",
    type: "income",
    accountId: "bank-1",
    isSplit: false,
    isLendingRepayment: false,
    isCardPaymentSettlement: false,
    createdAt: NOW,
    updatedAt: NOW,
    deviceId: "test",
  });
  await db.transactions.put({
    id: "tx-expense",
    amountMinor: 20_000,
    occurredAt: NOW + 1,
    localDate: "2026-12-02",
    note: "rent",
    type: "expense",
    accountId: "bank-1",
    isSplit: false,
    isLendingRepayment: false,
    isCardPaymentSettlement: false,
    createdAt: NOW,
    updatedAt: NOW,
    deviceId: "test",
  });
}

function totals(accounts: readonly Account[], transactions: readonly Transaction[]) {
  return {
    flow: flowTotals(transactions),
    worth: netWorthBreakdown(accounts),
    totalBalanceMinor: accounts.reduce((sum, a) => sum + a.balanceMinor, 0),
  };
}

async function currentTotals(db: PanamDatabase) {
  return totals(await db.accounts.toArray(), await db.transactions.toArray());
}

/* ------------------------------ tests ------------------------------ */

describe("corrupted backup rejected without modifying existing data", () => {
  it("v2 corrupted file leaves the existing database byte-for-byte untouched", async () => {
    await withTestDatabase(async (db) => {
      await seedBankAndSpending(db);
      const before = await snapshotDatabase(db);
      const beforeTotals = await currentTotals(db);

      // a structurally invalid v2 file (unknown key + dangling ref + bad paise)
      const corrupt = {
        schemaVersion: 2,
        exportedAt: NOW,
        deviceId: "x",
        accounts: [
          {
            id: "a",
            name: "x",
            type: "bank",
            balanceMinor: "NaN",
            createdAt: 0,
            updatedAt: 0,
            deviceId: "x",
            junk: true,
          },
        ],
        transactions: [
          {
            id: "t",
            amountMinor: 1,
            occurredAt: 0,
            localDate: "bad",
            note: "",
            type: "expense",
            accountId: "ghost",
            isSplit: false,
            isLendingRepayment: false,
            isCardPaymentSettlement: false,
            createdAt: 0,
            updatedAt: 0,
            deviceId: "x",
          },
        ],
        categories: [],
        people: [],
        recurringPayments: [],
        recurringOccurrences: [],
        investments: [],
        investmentOccurrences: [],
        lendingEntries: [],
        splitAllocations: [],
        creditCardEMIs: [],
        emiInstallments: [],
        cardPayments: [],
        loans: [],
        loanInstallments: [],
        settings: {},
      };

      const result = await restoreBackup(db, corrupt, { now: () => NOW });
      expect(result.ok).toBe(false);

      const after = await snapshotDatabase(db);
      expect(after.rows).toEqual(before.rows);
      expect(await currentTotals(db)).toEqual(beforeTotals);
    });
  });
});

describe("atomic restore — simulated transaction-abort (fake-indexeddb, NOT real tab kill)", () => {
  it("a throw mid-apply aborts the whole transaction: no partial data", async () => {
    await withTestDatabase(async (db) => {
      await seedBankAndSpending(db);
      const before = await snapshotDatabase(db);
      const beforeTotals = await currentTotals(db);

      // restoring a *valid* v1 backup, but a progress callback throws inside the tx
      const v1 = {
        version: 1,
        exportedAt: new Date(NOW).toISOString(),
        accounts: [
          {
            backupID: "new-acc",
            name: "New",
            type: "bank",
            balance: 1,
            createdAt: new Date(NOW).toISOString(),
          },
        ],
        categories: [],
        transactions: [],
        people: [],
        recurringPayments: [],
        recurringOccurrences: [],
        investments: [],
        investmentOccurrences: [],
        lendingEntries: [],
        splitAllocations: [],
        creditCardEMIs: [],
        emiInstallments: [],
        cardPayments: [],
        loans: [],
        loanInstallments: [],
      };

      const result = await restoreBackup(db, v1, {
        now: () => NOW,
        onProgress: (p) => {
          if (p.phase === "insert") throw new Error("simulated abort mid-apply");
        },
      });
      expect(result.ok).toBe(false);

      // nothing from the backup landed; original data intact; no partial state
      const after = await snapshotDatabase(db);
      expect(after.rows).toEqual(before.rows);
      expect(await db.accounts.get("new-acc")).toBeUndefined();
      expect(await currentTotals(db)).toEqual(beforeTotals);
    });
  });
});

describe("atomic restore + rollback to snapshot", () => {
  it("post-commit verification failure restores the pre-restore snapshot", async () => {
    await withTestDatabase(async (db) => {
      await seedBankAndSpending(db);
      const before = await snapshotDatabase(db);
      const beforeTotals = await currentTotals(db);

      // build a valid v2 backup of an *empty* DB to restore over current data
      const emptyV2 = await withTestDatabase(async (other) =>
        exportV2Backup(other, { now: NOW, deviceId: "x" }),
      );

      const result = await restoreBackup(db, JSON.parse(emptyV2) as unknown, {
        now: () => NOW,
        // app-level invariant fails after commit -> rollback
        verifyAfter: () => {
          throw new Error("totals mismatch");
        },
      });
      expect(result.ok).toBe(false);

      const after = await snapshotDatabase(db);
      expect(after.rows).toEqual(before.rows);
      expect(await currentTotals(db)).toEqual(beforeTotals);
    });
  });

  it("verifyAfter can assert financial totals; failure rolls back", async () => {
    await withTestDatabase(async (db) => {
      await seedBankAndSpending(db);
      const beforeTotals = await currentTotals(db);
      const backup = await exportV2Backup(db, { now: NOW, deviceId: "x" }); // backup of current DB

      let sawTotals: unknown;
      const okResult = await restoreBackup(db, JSON.parse(backup) as unknown, {
        now: () => NOW,
        verifyAfter: async (d) => {
          sawTotals = await currentTotals(d);
          // restoring identical data preserves totals; assert and don't throw
        },
      });
      expect(okResult.ok).toBe(true);
      expect(sawTotals).toEqual(beforeTotals);
    });
  });
});

describe("financial totals before and after restoration", () => {
  it("v2 restore of a DB's own backup preserves flow + net-worth + balances", async () => {
    await withTestDatabase(async (db) => {
      await seedBankAndSpending(db);
      const before = await currentTotals(db);
      const backup = await exportV2Backup(db, { now: NOW, deviceId: "x" });

      const result = await importV2Backup(db, JSON.parse(backup) as unknown, { now: () => NOW });
      expect(result.ok).toBe(true);

      const after = await currentTotals(db);
      expect(after).toEqual(before);
    });
  });

  it("v1 restore preserves totals for supported fields", async () => {
    await withTestDatabase(async (db) => {
      await seedBankAndSpending(db);
      const before = await currentTotals(db);

      // legacy v1 export of the same logical data; restore it over itself
      const v1 = await exportV1Backup(db, { now: NOW });
      const result = await importV1Backup(db, JSON.parse(v1) as unknown, { now: () => NOW });
      expect(result.ok).toBe(true);

      const after = await currentTotals(db);
      expect(after.totalBalanceMinor).toBe(before.totalBalanceMinor);
      expect(after.flow).toEqual(before.flow);
      expect(after.worth).toEqual(before.worth);
    });
  });
});
