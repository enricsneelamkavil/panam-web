/**
 * Dexie migration strategy and harness — `09` §6.3, D-07.
 *
 * Rules implemented here:
 *
 * 1. Every schema change increments the Dexie version and adds an `.upgrade()`
 *    (registered through `SchemaDefinition.upgrade` in `schema.ts`).
 * 2. Migrations are pure functions of existing rows and are covered by the
 *    harness tests (`migrations.test.ts`) with fixtures.
 * 3. Unit-changing migrations (rupees → paise) must be explicit, logged and
 *    idempotent — the log below records every applied version step.
 * 4. `meta.schemaVersion` mirrors `db.verno` for the backup codec (`09` §6.3).
 *
 * Dexie itself performs the IndexedDB `versionchange` upgrade during
 * `db.open()`; this module only observes the before/after versions, mirrors
 * them into `meta`, and appends an audit row. Nothing here rewrites entity
 * data, so running it twice is a no-op (idempotent by construction).
 */

import { err, ok, type AppError, type Result } from "@/lib/result";

import type { Clock } from "../repositories/run";

import { PanamDatabase, SCHEMA_VERSIONS, type SchemaDefinition } from "./schema";

export const SCHEMA_VERSION_KEY = "schemaVersion";
export const MIGRATION_LOG_KEY = "migrationLog";

export type MigrationLogEntry = {
  from: number | null;
  to: number;
  at: number;
};

export type MigrationResult = {
  /** `meta.schemaVersion` before this run, or `null` on a fresh database. */
  previousVersion: number | null;
  /** `db.verno` after Dexie applied every registered upgrade. */
  currentVersion: number;
  /** True when the mirror row had to be written (fresh DB or upgrade ran). */
  changed: boolean;
};

/** Reads `meta.schemaVersion` without writing anything. */
export async function readSchemaVersion(db: PanamDatabase): Promise<number | null> {
  const row = await db.meta.get(SCHEMA_VERSION_KEY);
  if (row === undefined) return null;
  return typeof row.value === "number" ? row.value : null;
}

/** Reads the migration audit log (empty list when never migrated). */
export async function readMigrationLog(db: PanamDatabase): Promise<MigrationLogEntry[]> {
  const row = await db.meta.get(MIGRATION_LOG_KEY);
  if (!Array.isArray(row?.value)) return [];
  return row.value as MigrationLogEntry[];
}

/**
 * Opens `db` (applying every registered `.upgrade()` in ascending version
 * order), then mirrors `db.verno` into `meta.schemaVersion` and appends a log
 * entry when the version moved. Safe to call on every start-up.
 */
export async function runMigrations(
  db: PanamDatabase,
  now: Clock = () => Date.now(),
): Promise<Result<MigrationResult>> {
  try {
    await db.open();
    const previous = await readSchemaVersion(db);
    const current = db.verno;
    if (previous === current) {
      return ok({ previousVersion: previous, currentVersion: current, changed: false });
    }

    const at = now();
    await db.transaction("rw", db.meta, async () => {
      await db.meta.put({ key: SCHEMA_VERSION_KEY, value: current });
      const log = await readMigrationLog(db);
      const entry: MigrationLogEntry = { from: previous, to: current, at };
      await db.meta.put({ key: MIGRATION_LOG_KEY, value: [...log, entry] });
    });

    return ok({ previousVersion: previous, currentVersion: current, changed: true });
  } catch (thrown) {
    return err(storageFailure(thrown));
  }
}

/** Normalises a Dexie/IndexedDB failure into a safe `StorageError`. */
export function storageFailure(thrown: unknown): AppError {
  const name = thrown instanceof Error ? thrown.name : "";
  switch (name) {
    case "QuotaExceededError":
      return {
        kind: "storage",
        code: "storage.quota-exceeded",
        message: "Not enough storage space to finish. Free some space and try again.",
      };
    case "VersionError":
      return {
        kind: "storage",
        code: "storage.version-conflict",
        message: "The stored data was created by a newer version of this app.",
      };
    case "SecurityError":
    case "InvalidStateError":
      return {
        kind: "storage",
        code: "storage.blocked",
        message: "Local storage is unavailable in this browser session.",
      };
    case "NotFoundError":
      return {
        kind: "storage",
        code: "storage.missing",
        message: "The local database could not be found.",
      };
    default:
      return {
        kind: "storage",
        code: "storage.unavailable",
        message: "Local storage could not be opened.",
      };
  }
}

/**
 * Migration harness: opens a database built from an arbitrary ordered list of
 * schema definitions. Tests use it to (a) start from an older schema with data
 * already in it, (b) reopen with a newer definition, and (c) assert the
 * upgrade ran and `meta.schemaVersion` mirrors the new `verno`.
 *
 * Production code always passes `SCHEMA_VERSIONS`.
 */
/**
 * Builds a database instance whose schema is exactly `versions` (ascending).
 * The migration harness uses it to simulate an older install: open with
 * `[v1]`, seed rows, close, then reopen with `[v1, v2]` and assert the
 * upgrade ran and the mirror row moved.
 */
export function createHarnessDatabase(
  name: string,
  versions: readonly SchemaDefinition[] = SCHEMA_VERSIONS,
): PanamDatabase {
  return new PanamDatabase(name, versions);
}
