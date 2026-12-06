import { importV2Backup } from "../backup/restore";
import {
  validateWorkspace,
  workspaceTables,
  workspaceText,
  type Workspace,
} from "../cloud/workspace";
import { ALL_STORES, PanamDatabase } from "../db/schema";
import { createRepoContext, write, type RepoContext } from "./run";

import type { Checkpoint } from "../cloud/sync";
import { checkpointKey, cloudDatabaseName, initialDigestKey } from "./sync-outbox";

async function snapshot(db: PanamDatabase) {
  const stores = Object.keys(workspaceTables) as (keyof typeof workspaceTables)[];
  const financial = Object.fromEntries(
    await Promise.all(stores.map(async (name) => [name, await db[name].toArray()])),
  );
  return validateWorkspace({
    version: 1,
    backup: { ...financial, settings: await db.settings.get("app") },
    importBatches: await db.importBatches.toArray(),
    importCandidates: await db.importCandidates.toArray(),
    jobRuns: await db.jobRuns.toArray(),
    syncLog: await db.syncLog.toArray(),
  });
}

export function captureWorkspace({ db }: RepoContext) {
  return db.transaction("r", [...ALL_STORES], () => snapshot(db));
}

export const cloudWorkspaceName = cloudDatabaseName;

export async function hydrateWorkspace(
  ownerId: string,
  workspace: Workspace,
  digest: string,
  checkpoint?: Checkpoint,
) {
  const db = new PanamDatabase(cloudWorkspaceName(ownerId));
  const ctx = createRepoContext(db);
  try {
    await write(ctx, async () => {
      const installed = await db.meta.get(initialDigestKey);
      if (installed && (checkpoint || installed.value === digest)) return;
      for (const store of ALL_STORES) {
        if (await db.table(store).count())
          throw new Error("This device already has a cloud copy. Its data was kept.");
      }
      const restored = await importV2Backup(db, {
        ...workspace.backup,
        schemaVersion: 2,
        exportedAt: 0,
        deviceId: "cloud-workspace",
      });
      if (!restored.ok) throw new Error(restored.error.message);
      await db.importBatches.bulkAdd(workspace.importBatches);
      await db.importCandidates.bulkAdd(workspace.importCandidates);
      await db.jobRuns.bulkAdd(workspace.jobRuns);
      await db.syncLog.bulkAdd(workspace.syncLog);
      if (workspaceText(await snapshot(db)) !== workspaceText(workspace)) {
        throw new Error("The downloaded workspace failed the local integrity check.");
      }
      await db.meta.add({ key: initialDigestKey, value: digest });
      if (checkpoint) await db.meta.add({ key: checkpointKey, value: checkpoint });
    });
  } finally {
    db.close();
  }
}

/** Offline access requires a successfully installed owner cache. */
export async function hasDownloadedWorkspace(ownerId: string) {
  const db = new PanamDatabase(cloudWorkspaceName(ownerId));
  try {
    return Boolean(await db.meta.get(initialDigestKey));
  } finally {
    db.close();
  }
}

export function isDownloadedWorkspace(ctx: RepoContext, ownerId: string) {
  return ctx.db.name === cloudWorkspaceName(ownerId);
}
