/**
 * Database open/initialise/recovery — `10` Phase 2 acceptance:
 * "DB init/recovery".
 */

import { describe, expect, it } from "vitest";

import { defaultSettings, type Settings } from "@/domain/models/supporting";
import { createTestDatabase } from "@/data/testing/harness";

import { closeDatabase, deleteDatabase, openDatabase } from "./open";
import { readMigrationLog, readSchemaVersion, storageFailure } from "./migrations";

const NOW = 1_772_000_000_000;

function uniqueName(prefix: string): string {
  return `${prefix}-${Math.random().toString(36).slice(2, 10)}`;
}

describe("openDatabase", () => {
  it("seeds settings and mirrors the schema version on first open", async () => {
    const name = uniqueName("panam-open-fresh");
    const opened = await openDatabase({ name, now: () => NOW });
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;

    expect(opened.value.migration).toEqual({
      previousVersion: null,
      currentVersion: 1,
      changed: true,
    });
    expect(await readSchemaVersion(opened.value.db)).toBe(1);

    const settings = await opened.value.db.settings.get("app");
    expect(settings).toEqual(defaultSettings(NOW));

    closeDatabase(opened.value.db);
    await deleteDatabase(name);
  });

  it("never overwrites an existing settings row on reopen (D-22)", async () => {
    const name = uniqueName("panam-open-reopen");
    const first = await openDatabase({ name, now: () => NOW });
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    await first.value.db.settings.put({
      ...defaultSettings(NOW),
      amountsHidden: true,
      salaryDay: 25,
    });
    closeDatabase(first.value.db);

    const second = await openDatabase({ name, now: () => NOW });
    expect(second.ok).toBe(true);
    if (!second.ok) return;

    // Existing row survives: no reseed, no version bump, no extra log entry.
    const settings = await second.value.db.settings.get("app");
    expect(settings?.amountsHidden).toBe(true);
    expect(settings?.salaryDay).toBe(25);
    expect(second.value.migration).toEqual({
      previousVersion: 1,
      currentVersion: 1,
      changed: false,
    });
    expect(await readMigrationLog(second.value.db)).toHaveLength(1);

    closeDatabase(second.value.db);
    await deleteDatabase(name);
  });

  it("does not mark a newly initialized incomplete database as existing-user onboarding", async () => {
    const name = uniqueName("panam-open-incomplete");
    const first = await openDatabase({ name, now: () => NOW });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect((await first.value.db.settings.get("app"))?.onboardingCompleted).toBe(false);
    closeDatabase(first.value.db);

    const second = await openDatabase({ name, now: () => NOW });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.value.migration.previousVersion).toBe(1);
    expect((await second.value.db.settings.get("app"))?.onboardingCompleted).toBe(false);

    closeDatabase(second.value.db);
    await deleteDatabase(name);
  });

  it("treats a migrated database without onboarding state as an existing user", async () => {
    const name = uniqueName("panam-open-migrated");
    const first = await openDatabase({ name, now: () => NOW });
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    const legacy = { ...defaultSettings(NOW) } as Partial<Settings>;
    delete legacy.onboardingCompleted;
    await first.value.db.settings.put(legacy as Settings);
    closeDatabase(first.value.db);

    const second = await openDatabase({ name, now: () => NOW });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.value.migration.previousVersion).toBe(1);
    expect((await second.value.db.settings.get("app"))?.onboardingCompleted).toBe(true);

    closeDatabase(second.value.db);
    await deleteDatabase(name);
  });

  it("normalises IndexedDB failures into safe storage errors", () => {
    // Dexie retries `VersionError` by opening without a version (Chrome
    // workaround), so the conflict mapping is asserted at `storageFailure`,
    // which every open/migration failure funnels through.
    const named = (name: string): Error => {
      const error = new Error("details that must not surface");
      error.name = name;
      return error;
    };

    expect(storageFailure(named("QuotaExceededError"))).toMatchObject({
      kind: "storage",
      code: "storage.quota-exceeded",
    });
    expect(storageFailure(named("VersionError"))).toMatchObject({
      code: "storage.version-conflict",
    });
    expect(storageFailure(named("SecurityError"))).toMatchObject({ code: "storage.blocked" });
    expect(storageFailure(named("InvalidStateError"))).toMatchObject({
      code: "storage.blocked",
    });
    expect(storageFailure(named("NotFoundError"))).toMatchObject({ code: "storage.missing" });
    expect(storageFailure(new Error("boom"))).toMatchObject({
      kind: "storage",
      code: "storage.unavailable",
    });

    // User-safe messages never echo the underlying error text.
    for (const thrown of [named("QuotaExceededError"), new Error("row account-999")]) {
      expect(storageFailure(thrown).message).not.toContain("account-999");
      expect(storageFailure(thrown).message).not.toContain("must not surface");
    }
  });

  it("starts fresh after the database is deleted", async () => {
    const test = await createTestDatabase({ now: () => NOW });
    await test.db.settings.put({ ...defaultSettings(NOW), amountsHidden: true });
    test.close();

    await deleteDatabase(test.name);

    const reopened = await openDatabase({ name: test.name, now: () => NOW });
    expect(reopened.ok).toBe(true);
    if (!reopened.ok) return;
    expect(reopened.value.migration.previousVersion).toBeNull();
    const settings = await reopened.value.db.settings.get("app");
    expect(settings?.amountsHidden).toBe(false);

    closeDatabase(reopened.value.db);
    await deleteDatabase(test.name);
  });

  it("closeDatabase is idempotent", async () => {
    const test = await createTestDatabase();
    closeDatabase(test.db);
    closeDatabase(test.db);
    await test.destroy();
    expect(true).toBe(true);
  });
});
