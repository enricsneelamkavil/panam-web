/** Application-facing local backup/restoration; UI never touches Dexie. */
import { err, type AppError, type Result } from "@/lib/result";

import { ENTITY_STORES } from "../db/schema";
import { deleteDatabase } from "../db/open";
import { exportV1Backup } from "../backup/v1-export";
import { exportV2Backup } from "../backup/v2";
import { restoreBackup, snapshotDatabase, type RestoreReport } from "../backup/restore";
import { runIntegrityCheck, type IntegrityReport } from "./integrity";
import type { RepoContext } from "./run";
import { isCloudDatabase } from "./sync-outbox";

const cloudCopyError = () =>
  err<AppError>({
    kind: "storage",
    code: "storage.cloud-copy",
    message: "Open the original device workspace to restore or reset local data.",
  });

export type BackupFormat = "v1" | "v2";
export type BackupSummary = {
  counts: Record<string, number>;
  totalFinancialRecords: number;
  eventsRebuiltSourceNote: string;
  secretsIncluded: false;
  formats: readonly BackupFormat[];
};

export type BackupRepository = {
  exportJson(format: BackupFormat): Promise<string>;
  summary(): Promise<BackupSummary>;
  integrity(): Promise<IntegrityReport>;
  restore(raw: string): Promise<Result<RestoreReport>>;
  reset(): Promise<Result<void>>;
};

export function backupRepository(ctx: RepoContext): BackupRepository {
  return {
    async exportJson(format) {
      return format === "v1" ? exportV1Backup(ctx.db) : exportV2Backup(ctx.db);
    },
    async summary() {
      const snapshot = await snapshotDatabase(ctx.db);
      const counts: Record<string, number> = {};
      for (const store of ENTITY_STORES) counts[store] = (snapshot.rows[store] ?? []).length;
      return {
        counts,
        totalFinancialRecords: Object.values(counts).reduce((total, count) => total + count, 0),
        eventsRebuiltSourceNote: "Derived events are rebuilt; secrets are never included.",
        secretsIncluded: false,
        formats: ["v2", "v1"],
      };
    },
    async integrity() {
      return runIntegrityCheck(ctx);
    },
    async restore(raw) {
      return isCloudDatabase(ctx.db) ? cloudCopyError() : restoreBackup(ctx.db, raw);
    },
    async reset() {
      if (isCloudDatabase(ctx.db)) return cloudCopyError();
      const name = ctx.db.name;
      ctx.db.close();
      return deleteDatabase(name);
    },
  };
}

export type BackupRepositoryError = AppError;
