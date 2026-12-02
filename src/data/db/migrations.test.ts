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
import { applySchema, V1_STORES, type SchemaDefinition } from "./schema";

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
      previousVersion: 1,
      currentVersion: 1,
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
