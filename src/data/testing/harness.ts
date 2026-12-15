/**
 * Data-layer test harness — `10` Phase 2 (fake-indexeddb).
 *
 * Every test gets a fresh, uniquely named database opened through the real
 * `openDatabase` path (schema v1, migrations mirror, settings seed), so the
 * tests exercise exactly what production runs. `fake-indexeddb/auto` is
 * imported here as well as in `vitest.setup.ts`: the setup file guarantees
 * ordering for every suite, while this import keeps the harness self-
 * contained if it is ever used from a non-default runner.
 *
 * Fixture loading always returns a fresh parse: the v1 parser mutates raw
 * rows while converting (dangling references are deleted in place), so tests
 * must never share one object graph.
 */

import "fake-indexeddb/auto";

import fullV1 from "@/data/backup/fixtures/backup-v1-full.json";
import minimalV1 from "@/data/backup/fixtures/backup-v1-minimal.json";

import { deleteDatabase, openDatabase, type OpenOptions } from "@/data/db/open";
import type { PanamDatabase } from "@/data/db/schema";

let sequence = 0;

export type TestDatabase = {
  db: PanamDatabase;
  name: string;
  /** Closes the connection (safe to call more than once). */
  close(): void;
  /** Closes and deletes the database — call from `afterEach`/`finally`. */
  destroy(): Promise<void>;
};

/** Opens a fresh, uniquely named database with schema v1 + seeded settings. */
export async function createTestDatabase(options: OpenOptions = {}): Promise<TestDatabase> {
  sequence += 1;
  const name = options.name ?? `panam-test-${sequence}-${Math.random().toString(36).slice(2, 8)}`;
  const opened = await openDatabase({ ...options, name });
  if (!opened.ok) {
    throw new Error(`test database failed to open: ${opened.error.message}`);
  }
  const { db } = opened.value;
  return {
    db,
    name,
    close: () => {
      if (db.isOpen()) db.close();
    },
    destroy: async () => {
      if (db.isOpen()) db.close();
      await deleteDatabase(name);
    },
  };
}

/** Runs `fn` against a fresh database and always destroys it afterwards. */
export async function withTestDatabase<T>(fn: (db: PanamDatabase) => Promise<T>): Promise<T> {
  const test = await createTestDatabase();
  try {
    return await fn(test.db);
  } finally {
    await test.destroy();
  }
}

const FIXTURES = {
  "backup-v1-full.json": fullV1,
  "backup-v1-minimal.json": minimalV1,
} as const;

export type FixtureName = keyof typeof FIXTURES;

/**
 * Freshly parsed copy of a backup fixture. The v1 parser mutates raw rows
 * while converting, so callers must never share one object graph.
 */
export function loadFixture(name: FixtureName): unknown {
  return JSON.parse(JSON.stringify(FIXTURES[name])) as unknown;
}
