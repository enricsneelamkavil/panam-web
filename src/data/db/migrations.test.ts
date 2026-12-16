/**
 * Dexie migration strategy + harness — `09` §6.3, `10` Phase 2.
 *
 * Simulates an older install: open with a subset schema, write rows, close,
 * reopen with the current definitions, and assert the upgrade ran, the rows
 * survived, and the audit log recorded the step.
 */

import Dexie from "dexie";
import { describe, expect, it } from "vitest";

import { account } from "@/domain/testing/factories";
import { createTestDatabase } from "@/data/testing/harness";

import {
  MIGRATION_LOG_KEY,
  readMigrationLog,
  readSchemaVersion,
  runMigrations,
} from "./migrations";
import { deleteDatabase, openDatabase } from "./open";
import { applySchema, SCHEMA_VERSIONS, V1_STORES, type SchemaDefinition } from "./schema";

const NOW = 1_772_000_000_000;

/** A plausible "shipped earlier" schema: only the stores that existed then. */
const OLD_VERSIONS: readonly SchemaDefinition[] = [
  {
    version: 1,
    stores: {
      meta: "key",
      settings: "id",
      accounts: "id, type, name, createdAt, deletedAt",
    },
  },
];

const MIGRATED_VERSIONS: readonly SchemaDefinition[] = [
  ...OLD_VERSIONS,
  {
    version: 2,
    stores: V1_STORES,
    // Pure function of existing rows: marks accounts written before v2.
    upgrade: async (tx) => {
      await tx
        .table("accounts")
        .toCollection()
        .modify((row) => {
          row.name = `${row.name} (migrated)`;
        });
    },
  },
];

describe("migration harness", () => {
  it("upgrades an older install, keeps rows and logs the step", async () => {
    const older = await createTestDatabase({ versions: OLD_VERSIONS, now: () => NOW });
    await older.db.accounts.put(account({ id: "acc-old", name: "Survivor" }));
    older.close();

    const upgraded = await openDatabase({
      name: older.name,
      versions: MIGRATED_VERSIONS,
      now: () => NOW,
    });
    expect(upgraded.ok).toBe(true);
    if (!upgraded.ok) return;
    const { db, migration } = upgraded.value;

    expect(migration).toEqual({ previousVersion: 1, currentVersion: 2, changed: true });
    expect(await readSchemaVersion(db)).toBe(2);

    // Data survived and the registered `.upgrade()` hook rewrote it.
    const survivor = await db.accounts.get("acc-old");
    expect(survivor?.name).toBe("Survivor (migrated)");

    // Stores that only exist in v2 are usable and empty.
    expect(await db.transactions.count()).toBe(0);
    expect(await db.events.count()).toBe(0);
    expect(await db.settings.get("app")).toBeDefined();

    expect(await readMigrationLog(db)).toEqual([
      { from: null, to: 1, at: NOW },
      { from: 1, to: 2, at: NOW },
    ]);

    db.close();
    await deleteDatabase(older.name);
  });

  it("runMigrations is idempotent: second run changes nothing", async () => {
    const test = await createTestDatabase({ now: () => NOW });

    const again = await runMigrations(test.db, () => NOW);
    expect(again.ok).toBe(true);
    if (!again.ok) return;
    expect(again.value).toEqual({
      previousVersion: 4,
      currentVersion: 4,
      changed: false,
    });
    expect(await readMigrationLog(test.db)).toHaveLength(1);

    // The audit row stays a single entry, not one per call.
    const row = await test.db.meta.get(MIGRATION_LOG_KEY);
    expect(Array.isArray(row?.value)).toBe(true);
    expect((row?.value as unknown[]).length).toBe(1);

    await test.destroy();
  });

  it("rejects an empty schema list", () => {
    const db = new Dexie(`panam-empty-${Math.random().toString(36).slice(2, 10)}`);
    expect(() => applySchema(db, [])).toThrow(/at least one version/);
    db.close();
  });
});

describe("Dexie v1→v2 investment security identity migration", () => {
  it("adds isin/symbol columns and leaves legacy rows without identifiers", async () => {
    const older = await createTestDatabase({ versions: OLD_VERSIONS, now: () => NOW });
    // Seed through the full current schema so the `investments` store exists.
    const current = await openDatabase({
      name: older.name,
      versions: SCHEMA_VERSIONS,
      now: () => NOW,
    });
    if (!current.ok) throw new Error(current.error.message);
    const { db } = current.value;

    // Legacy row has no isin/symbol (missing identifiers remain unknown).
    await db.investments.add({
      id: "inv-legacy",
      instrumentType: "mutualFund",
      name: "Legacy Fund",
      amountMinor: 50_000,
      date: "2026-01-01",
      note: "",
      isRecurring: false,
      isActive: true,
      isPaused: false,
      autopayEnabled: false,
      priorAmountMinor: 0,
      createdAt: NOW,
      updatedAt: NOW,
      deviceId: "dev",
    });
    db.close();

    const reopened = await openDatabase({ name: older.name, versions: SCHEMA_VERSIONS, now: () => NOW });
    if (!reopened.ok) throw new Error(reopened.error.message);
    const { db: db2, migration } = reopened.value;
    expect(migration.currentVersion).toBe(4);

    const legacy = await db2.investments.get("inv-legacy");
    expect(legacy?.isin).toBeUndefined();
    expect(legacy?.symbol).toBeUndefined();
    expect(legacy?.name).toBe("Legacy Fund");
    expect(legacy?.amountMinor).toBe(50_000);

    // A newly written row may carry identifiers; old rows are untouched.
    await db2.investments.put({
      ...(legacy!),
      id: "inv-new",
      name: "New Fund",
      isin: "INE009A01021",
      symbol: "RELIANCE",
    });
    const fresh = await db2.investments.get("inv-new");
    expect(fresh?.isin).toBe("INE009A01021");
    expect(fresh?.symbol).toBe("RELIANCE");
    // Legacy row still has no identifiers.
    const stillLegacy = await db2.investments.get("inv-legacy");
    expect(stillLegacy?.isin).toBeUndefined();
    expect(stillLegacy?.symbol).toBeUndefined();

    db2.close();
    await deleteDatabase(older.name);
  });

  describe("CC2-A: creditLimitGroups migration", () => {
    it("adds only v4 shared-limit storage and preserves v3 independent cards", async () => {
      for (const { stores } of SCHEMA_VERSIONS.slice(0, 3)) {
        expect(stores).not.toHaveProperty("creditLimitGroups");
        expect(stores.accounts).toBe("id, type, name, createdAt, deletedAt");
      }
      const older = await createTestDatabase({ versions: SCHEMA_VERSIONS.slice(0, 3), now: () => NOW });
      const legacyCard = account({ type: "creditCard", balanceMinor: -3_000, creditLimitMinor: 45_000 });
      await older.db.accounts.add(legacyCard);
      expect(older.db.tables.map(({ name }) => name)).not.toContain("creditLimitGroups");
      older.close();

      const upgraded = await openDatabase({
        name: older.name,
        versions: SCHEMA_VERSIONS,
        now: () => NOW,
      });
      if (!upgraded.ok) throw new Error(upgraded.error.message);
      const { db, migration } = upgraded.value;
      expect(migration.currentVersion).toBe(4);
      expect(await db.creditLimitGroups.count()).toBe(0);
      expect(await db.accounts.get(legacyCard.id)).toEqual(legacyCard);

      // Write a group through the new store.
      await db.creditLimitGroups.put({
        id: "grp-1",
        name: "Shared Card Group",
        creditLimitMinor: 100_000,
        createdAt: NOW,
        updatedAt: NOW,
        deviceId: "test",
      });

      const group = await db.creditLimitGroups.get("grp-1");
      expect(group?.name).toBe("Shared Card Group");
      expect(group?.creditLimitMinor).toBe(100_000);

      db.close();
      await deleteDatabase(older.name);
    });
  });
});
