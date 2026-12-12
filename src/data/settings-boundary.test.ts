import { describe, expect, expectTypeOf, it } from "vitest";

import { defaultSettings } from "@/domain/models/supporting";
import { restoreBackup, importV1Backup } from "./backup/restore";
import { exportV2Backup, payloadSchema } from "./backup/v2";
import {
  captureWorkspace,
  cloudWorkspaceName,
  hydrateWorkspace,
} from "./repositories/cloud-workspace";
import { createRepoContext } from "./repositories/run";
import { enrollLocalAppLock, readAppLockReadiness } from "./repositories/app-lock";
import { jobRunsRepository } from "./repositories/job-runs";
import { processOnOpenIntegrations } from "./repositories/on-open-integrations";
import { settingsRepository } from "./repositories/settings";
import { archivePrefix, queuePrefix, type QueuedCommand } from "./repositories/sync-outbox";
import { syncWorkspace } from "./repositories/workspace-sync";
import { createTestDatabase, loadFixture } from "./testing/harness";
import { PanamDatabase } from "./db/schema";
import {
  mergeOwnerSettings,
  portableSettings,
  settingsFields,
  type UnclassifiedSetting,
} from "./settings-boundary";
import { workspaceText } from "./cloud/workspace";

const today = "2026-01-15";
const devicePatch = {
  amountsHidden: true,
  dailyReminderEnabled: true,
  dailyReminderHour: 8,
  dailyReminderMinute: 37,
};

describe("settings boundaries", () => {
  it("classifies all 28 model and V2 fields exactly once", () => {
    expectTypeOf<UnclassifiedSetting>().toEqualTypeOf<never>();
    const fields = Object.values(settingsFields).flat();
    expect(Object.values(settingsFields).map((group) => group.length)).toEqual([20, 4, 2, 2]);
    expect(fields).toHaveLength(28);
    expect(new Set(fields).size).toBe(28);
    expect([...fields].sort()).toEqual(Object.keys(payloadSchema.shape.settings.shape).sort());
    expect([...fields].sort()).toEqual([...Object.keys(defaultSettings(0)), "upiLogos"].sort());
    expect(
      payloadSchema.shape.settings.safeParse({ ...defaultSettings(0), future: true }).success,
    ).toBe(false);
  });

  it("treats schedules and structured values as atomic and distinguishes independent edits", () => {
    const before = defaultSettings(0);
    const remote = {
      ...before,
      salaryDay: 14,
      salaryDayMode: "custom" as const,
      dashboardHiddenSections: ["totals"],
    };
    const independent = mergeOwnerSettings(before, { ...before, autopayHour: 3 }, remote);
    expect(independent.overlaps).toBe(false);
    expect(independent.row).toMatchObject({
      salaryDay: 14,
      autopayHour: 3,
      dashboardHiddenSections: ["totals"],
    });
    const overlap = mergeOwnerSettings(
      before,
      { ...before, salaryDayMode: "last", dashboardSectionOrder: ["totals"] },
      remote,
    );
    expect(overlap.overlaps).toBe(true);
    expect(overlap.row).toMatchObject({
      salaryDay: before.salaryDay,
      salaryDayMode: "last",
      dashboardSectionOrder: ["totals"],
      dashboardHiddenSections: [],
    });
    const withLogo = { ...before, upiLogos: { example: "fixture" } };
    expect(mergeOwnerSettings(withLogo, before, withLogo).row).not.toHaveProperty("upiLogos");
  });

  it("preserves existing device preferences and trusted jobs across hydration, pull and reload", async () => {
    const source = await createTestDatabase();
    const owner = crypto.randomUUID();
    const foreign = crypto.randomUUID();
    const db = new PanamDatabase(cloudWorkspaceName(owner));
    const otherDb = new PanamDatabase(cloudWorkspaceName(foreign));
    const ctx = createRepoContext(db, { now: () => 456 });
    const settings = settingsRepository(ctx);
    const jobs = jobRunsRepository(ctx);
    try {
      const raw = { ...devicePatch, future: "ignored", updatedAt: 555 };
      await settings.update(raw);
      await db.jobRuns.put({ id: "legacy", lastRunLocalDate: today, lastResult: "ok" });
      expect(await jobs.get("legacy")).toBeNull();
      expect(await jobs.claimOnce("legacy", today)).toBe(true);
      await jobs.succeed("legacy", today, 99);
      const workspace = await captureWorkspace(createRepoContext(source.db));
      const mixed = {
        ...workspace,
        jobRuns: [{ id: "legacy", lastResult: "error" as const }],
        backup: {
          ...workspace.backup,
          settings: { ...workspace.backup.settings, salaryDay: 12, autoBackupEnabled: true },
        },
      };
      const base = { epoch: crypto.randomUUID(), revision: 0 };
      await hydrateWorkspace(owner, mixed, "a".repeat(64), base);
      expect(await settings.get()).toMatchObject({
        ...devicePatch,
        salaryDay: 12,
        autoBackupEnabled: false,
      });
      expect(await settings.get()).not.toHaveProperty("future");
      expect(await jobs.get("legacy")).toMatchObject({ lastRunAt: 99 });
      const initial = workspaceText(await captureWorkspace(ctx));
      const later = settingsRepository(createRepoContext(db, { now: () => 999 }));
      await later.update({ dailyReminderMinute: 41 });
      expect((await settings.get()).updatedAt).toBe(999);
      expect(workspaceText(await captureWorkspace(ctx))).toBe(initial);
      expect(await db.meta.where(":id").startsWith(queuePrefix).count()).toBe(0);
      const transport: typeof fetch = async () =>
        Response.json({
          epoch: base.epoch,
          more: false,
          commits: [
            {
              revision: 1,
              changes: [
                { store: "jobRuns", id: "legacy", row: { id: "legacy", lastResult: "error" } },
                {
                  store: "settings",
                  id: "app",
                  row: { ...mixed.backup.settings, salaryDay: 19, dailyReminderMinute: 1 },
                },
              ],
            },
          ],
        });
      expect(await syncWorkspace(ctx, owner, new AbortController().signal, transport)).toBe(
        "synced",
      );
      expect(await db.meta.where(":id").startsWith(queuePrefix).count()).toBe(0);
      db.close();
      await db.open();
      expect(await settings.get()).toMatchObject({
        ...devicePatch,
        dailyReminderMinute: 41,
        salaryDay: 19,
      });
      expect(await jobs.get("legacy")).toMatchObject({ lastRunAt: 99 });
      expect((await captureWorkspace(ctx)).jobRuns).toEqual([]);
      await hydrateWorkspace(foreign, mixed, "b".repeat(64), base);
      expect(await settingsRepository(createRepoContext(otherDb)).get()).toMatchObject({
        amountsHidden: false,
        dailyReminderEnabled: false,
      });
      expect(await otherDb.jobRuns.count()).toBe(0);
      expect(await otherDb.secrets.count()).toBe(0);
    } finally {
      await Promise.all([source.destroy(), db.delete(), otherDb.delete()]);
    }
  });

  it("keeps an unsafe legacy queued settings request intact for review", async () => {
    const owner = crypto.randomUUID();
    const source = await createTestDatabase();
    const db = new PanamDatabase(cloudWorkspaceName(owner));
    try {
      const base = { epoch: crypto.randomUUID(), revision: 0 };
      await hydrateWorkspace(
        owner,
        await captureWorkspace(createRepoContext(source.db)),
        "a".repeat(64),
        base,
      );
      const command: QueuedCommand = {
        version: 1,
        id: crypto.randomUUID(),
        changes: [
          {
            store: "settings",
            id: "app",
            row: { ...portableSettings(defaultSettings(0)), salaryDay: 17 },
          },
        ],
      };
      await db.meta.add({ key: queuePrefix + "1", value: command });
      expect(
        await syncWorkspace(
          createRepoContext(db),
          owner,
          new AbortController().signal,
          async () => {
            throw new Error("Unexpected network request");
          },
        ),
      ).toBe("conflict");
      expect((await db.meta.get(queuePrefix + "1"))?.value).toEqual(command);
    } finally {
      await Promise.all([source.destroy(), db.delete()]);
    }
  });

  it("projects an unsubmitted legacy request before sending and keeps its ID and original", async () => {
    const owner = crypto.randomUUID();
    const source = await createTestDatabase();
    const db = new PanamDatabase(cloudWorkspaceName(owner));
    try {
      const base = { epoch: crypto.randomUUID(), revision: 0 };
      const workspace = await captureWorkspace(createRepoContext(source.db));
      await hydrateWorkspace(owner, workspace, "a".repeat(64), base);
      const prior = {
        ...portableSettings(workspace.backup.settings),
        ...devicePatch,
        updatedAt: 19,
      };
      const command: QueuedCommand = {
        version: 1,
        id: crypto.randomUUID(),
        changes: [
          { store: "settings", id: "app", row: { ...prior, salaryDay: 17, updatedAt: 20 } },
          { store: "jobRuns", id: "old-job", row: { id: "old-job", lastResult: "ok" } },
        ],
        before: [
          { store: "settings", id: "app", row: prior },
          { store: "jobRuns", id: "old-job", row: null },
        ],
      };
      await db.meta.add({ key: queuePrefix + "1", value: command });
      let sent: unknown;
      expect(
        await syncWorkspace(
          createRepoContext(db),
          owner,
          new AbortController().signal,
          async (input, init) => {
            if (String(input).endsWith("/push")) {
              sent = JSON.parse(String(init?.body));
              return Response.json({ acknowledged: { ...base, revision: 1 } });
            }
            return Response.json({ epoch: base.epoch, commits: [], more: false });
          },
        ),
      ).toBe("synced");
      expect(sent).toEqual({
        version: 1,
        id: command.id,
        base,
        changes: [
          {
            store: "settings",
            id: "app",
            row: { ...portableSettings(workspace.backup.settings), salaryDay: 17 },
          },
        ],
      });
      expect((await db.meta.where(":id").startsWith(archivePrefix).first())?.value).toMatchObject({
        commands: [command],
      });
    } finally {
      await Promise.all([source.destroy(), db.delete()]);
    }
  });

  it("exports placeholders and restores legacy V2 owner preferences atomically with exact ledger and local protection", async () => {
    const source = await createTestDatabase();
    // Local-only enrollment uses the original database namespace.
    const db = new PanamDatabase("panam");
    try {
      expect((await importV1Backup(source.db, loadFixture("backup-v1-full.json"))).ok).toBe(true);
      await settingsRepository(createRepoContext(source.db)).update({
        ...devicePatch,
        salaryDay: 14,
        autoBackupEnabled: true,
        biometricLockEnabled: false,
        autoEmailFetchEnabled: false,
      });
      const exportAt = 1_768_451_400_000;
      const backup = JSON.parse(await exportV2Backup(source.db, { now: exportAt }));
      expect(backup.settings).toEqual(portableSettings((await source.db.settings.get("app"))!));
      for (const key of ["secrets", "meta", "jobRuns", "events", "syncLog"])
        expect(backup).not.toHaveProperty(key);
      Object.assign(backup.settings, {
        amountsHidden: false,
        dailyReminderEnabled: false,
        dailyReminderHour: 23,
        autoBackupEnabled: true,
        updatedAt: 777,
      });
      const ctx = createRepoContext(db, { now: () => exportAt });
      const scope = { databaseName: db.name, ownerId: null };
      await settingsRepository(ctx).update(devicePatch);
      await enrollLocalAppLock(ctx, scope, "synthetic-local-restore", () => {});
      const credentials = await db.secrets.toArray();
      const metadata = await db.meta.toArray();
      const failed = await restoreBackup(db, backup, {
        verifyAfter: () => {
          throw new Error("Synthetic restore failure");
        },
      });
      expect(failed.ok).toBe(false);
      expect(await db.transactions.count()).toBe(0);
      expect((await settingsRepository(ctx).get()).salaryDay).toBe(1);
      const restored = await restoreBackup(db, backup, { now: () => exportAt });
      expect(restored).toMatchObject({ ok: true, value: { settingsApplied: "owner preferences" } });
      expect(await settingsRepository(ctx).get()).toMatchObject({
        ...devicePatch,
        salaryDay: 14,
        autoBackupEnabled: false,
        biometricLockEnabled: false,
      });
      expect(await db.transactions.toArray()).toEqual(await source.db.transactions.toArray());
      expect(await db.accounts.toArray()).toEqual(await source.db.accounts.toArray());
      expect(await db.recurringOccurrences.toArray()).toEqual(
        await source.db.recurringOccurrences.toArray(),
      );
      expect(await db.secrets.toArray()).toEqual(credentials);
      expect(await db.meta.toArray()).toEqual(metadata);
      expect(await readAppLockReadiness(ctx, scope)).toMatchObject({ status: "configured" });
      expect(await processOnOpenIntegrations(ctx)).toEqual({
        autoBackup: "skipped",
        autoEmail: "skipped",
      });
      expect(await db.jobRuns.count()).toBe(0);
    } finally {
      await Promise.all([source.destroy(), db.delete()]);
    }
  });
});
