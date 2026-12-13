/**
 * v1 round-trip — `10` Phase 2 acceptance: "export v1 → re-import →
 * structural diff empty except documented defaults", and `09` §14.3
 * (golden iOS fixture → import → export → structural diff empty).
 *
 * Two complementary checks:
 *  1. domain rows: import the fixture into database A, export, import that
 *     export into database B, then `diffRows` A against B with
 *     `V1_ROUND_TRIP_IGNORES` (the documented default map) — empty for
 *     every table.
 *  2. golden iOS JSON: import fixture → export → `diffJson` against the
 *     fixture itself (only `exportedAt` may differ).
 */

import { describe, expect, it } from "vitest";

import {
  createTestDatabase,
  loadFixture,
  withTestDatabase,
} from "@/data/testing/harness";

import { startOfLocalDayInstant } from "@/domain/dates";

import { diffJson, diffRows, eventKey, V1_ROUND_TRIP_IGNORES } from "./diff";
import { importV1Backup } from "./restore";
import { exportV1Backup } from "./v1-export";

const NOW = 1_772_000_000_000;
const EXPORTED_AT = Date.parse("2026-03-10T12:00:00Z");

type Row = { id: string };

const TABLES = [
  "accounts",
  "categories",
  "transactions",
  "people",
  "recurringPayments",
  "recurringOccurrences",
  "investments",
  "investmentOccurrences",
  "lendingEntries",
  "splitAllocations",
  "creditCardEMIs",
  "emiInstallments",
  "cardPayments",
  "loans",
  "loanInstallments",
  "events",
] as const;

function fixture(): Record<string, unknown> {
  return loadFixture("backup-v1-full.json") as Record<string, unknown>;
}

async function importFixture(db: Parameters<typeof importV1Backup>[0]): Promise<void> {
  const result = await importV1Backup(db, fixture(), { now: () => NOW });
  if (!result.ok) throw new Error(`fixture import failed: ${result.error.message}`);
}

describe("v1 export → re-import (roadmap round trip)", () => {
  it("domain rows diff empty except the documented default map", async () => {
    const a = await createTestDatabase();
    const b = await createTestDatabase();
    try {
      await importFixture(a.db);
      const exported = await exportV1Backup(a.db, { now: EXPORTED_AT });

      const reimported = await importV1Backup(
        b.db,
        JSON.parse(exported) as Record<string, unknown>,
        {
          now: () => NOW,
        },
      );
      expect(reimported.ok).toBe(true);
      if (!reimported.ok) return;

      for (const table of TABLES) {
        const before = (await a.db.table(table).toArray()) as unknown as Row[];
        const after = (await b.db.table(table).toArray()) as unknown as Row[];
        const differences = diffRows<Row>(table, before, after, {
          ignore: V1_ROUND_TRIP_IGNORES[table] ?? new Set<string>(),
          keyOf: table === "events" ? (row) => eventKey(row as never) : (row) => row.id,
        });
        expect(differences).toEqual([]);
      }

      // Settings: only `updatedAt` may move (documented list-merge refresh).
      const settingsA = await a.db.settings.get("app");
      const settingsB = await b.db.settings.get("app");
      const settingsDiff = diffRows(
        "settings",
        settingsA ? [settingsA] : [],
        settingsB ? [settingsB] : [],
        { ignore: V1_ROUND_TRIP_IGNORES.settings ?? new Set<string>() },
      );
      expect(settingsDiff).toEqual([]);
    } finally {
      await a.destroy();
      await b.destroy();
    }
  });

  it("exporting twice with the same clock is byte-identical", async () => {
    await withTestDatabase(async (db) => {
      await importFixture(db);
      const first = await exportV1Backup(db, { now: EXPORTED_AT });
      const second = await exportV1Backup(db, { now: EXPORTED_AT });
      expect(first).toBe(second);
    });
  });
});

describe("golden iOS fixture (09 §14.3)", () => {
  it("import → export reproduces the fixture, only exportedAt may differ", async () => {
    const golden = fixture();
    const exported = await withTestDatabase(async (db) => {
      await importFixture(db);
      return exportV1Backup(db, { now: Date.parse(String(golden.exportedAt)) });
    });

    const differences = diffJson(golden, JSON.parse(exported) as unknown, ["exportedAt"]);
    expect(differences).toEqual([]);
  });

  it("round-trips twice without drift", async () => {
    const once = await withTestDatabase(async (db) => {
      await importFixture(db);
      return exportV1Backup(db, { now: EXPORTED_AT });
    });
    const twice = await withTestDatabase(async (db) => {
      const result = await importV1Backup(db, JSON.parse(once) as Record<string, unknown>, {
        now: () => NOW,
      });
      expect(result.ok).toBe(true);
      return exportV1Backup(db, { now: EXPORTED_AT });
    });
    expect(twice).toBe(once);
  });

  it("refuses V1 export when a transaction carries investmentPurchase provenance", async () => {
    await withTestDatabase(async (db) => {
      const txnId = "txn-purchase-1";
      await db.transactions.add({
        id: txnId,
        createdAt: NOW,
        updatedAt: NOW,
        deviceId: "test",
        amountMinor: 50_000,
        occurredAt: startOfLocalDayInstant("2026-01-15"),
        localDate: "2026-01-15",
        note: "Funded purchase",
        type: "expense",
        accountId: "acct-1",
        isSplit: false,
        isLendingRepayment: false,
        isCardPaymentSettlement: false,
        investmentPurchase: { investmentId: "inv-1", lotId: txnId },
      });
      await expect(
        exportV1Backup(db, { now: EXPORTED_AT }),
      ).rejects.toThrow(/v1 export is not available/i);
    });
  });
});
