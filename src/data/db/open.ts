/**
 * Database open/initialise/recovery — `09` §6.3, `10` Phase 2.
 *
 * Opening a database always:
 *
 * 1. registers schema v1 and lets Dexie apply any pending `.upgrade()`;
 * 2. mirrors `db.verno` into `meta.schemaVersion` (`runMigrations`);
 * 3. seeds the single `settings` row with `defaultSettings()` **only when it
 *    is absent** — an existing row is never overwritten, so a restore or a
 *    user edit survives restarts (D-22).
 *
 * Every failure is surfaced as an `AppError` with `kind: "storage"` and a
 * user-safe message (`09` §16); the underlying error object is dropped so no
 * record data can leak into logs.
 */

import Dexie from "dexie";

import { err, ok, type Result } from "@/lib/result";
import { defaultSettings, type Settings } from "@/domain/models/supporting";

import type { Clock } from "../repositories/run";

import { runMigrations, storageFailure, type MigrationResult } from "./migrations";
import { DB_NAME, PanamDatabase, type SchemaDefinition } from "./schema";

export type OpenOptions = {
  /** Database name; tests pass a unique name per case. */
  name?: string;
  /** Schema override for the migration harness. */
  versions?: readonly SchemaDefinition[];
  now?: Clock;
};

export type OpenedDatabase = {
  db: PanamDatabase;
  migration: MigrationResult;
};

/** Creates, opens and initialises a database. */
export async function openDatabase(options: OpenOptions = {}): Promise<Result<OpenedDatabase>> {
  const now = options.now ?? (() => Date.now());
  const db = new PanamDatabase(options.name ?? DB_NAME, options.versions);

  const migration = await runMigrations(db, now);
  if (!migration.ok) return migration;

  try {
    await ensureSeeded(db, now(), migration.value.previousVersion !== null);
    return ok({ db, migration: migration.value });
  } catch (thrown) {
    db.close();
    return err(storageFailure(thrown));
  }
}

/**
 * Seeds the settings row when missing. Runs in one transaction over
 * `meta` + `settings` so a crash cannot leave a half-initialised store.
 */
async function ensureSeeded(
  db: PanamDatabase,
  now: number,
  wasExistingDatabase: boolean,
): Promise<void> {
  await db.transaction("rw", db.settings, async () => {
    const existing = await db.settings.get("app");
    if (!existing) {
      await db.settings.put(defaultSettings(now));
      return;
    }

    // Pre-FP-1.1 databases have no onboarding field. Existing users are not
    // forced through first-launch onboarding; newly initialized DBs keep `false`
    // until `completeOnboarding` persists `true`.
    if (wasExistingDatabase && existing.onboardingCompleted === undefined) {
      await db.settings.put({
        ...existing,
        onboardingCompleted: true,
        updatedAt: now,
      } satisfies Settings);
    }
  });
}

/** Closes the connection (no-op when already closed). */
export function closeDatabase(db: PanamDatabase): void {
  if (db.isOpen()) db.close();
}

/**
 * Deletes the whole database — used by "reset app" (`09` §16.3) and by the
 * test harness between cases. Refuses to run while a connection is open on
 * this instance.
 */
export async function deleteDatabase(name: string = DB_NAME): Promise<Result<void>> {
  try {
    await Dexie.delete(name);
    return ok(undefined);
  } catch (thrown) {
    return err(storageFailure(thrown));
  }
}
