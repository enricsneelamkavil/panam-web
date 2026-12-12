import Dexie from "dexie";

import { migrationDigest } from "../cloud/migration";
import { checkpointSchema } from "../cloud/sync";
import { workspaceReport, workspaceText } from "../cloud/workspace";
import { ALL_STORES, DB_NAME, PanamDatabase } from "../db/schema";
import { assertAppLockAccess, type AppLockGrant, type AppLockScope } from "./app-lock";
import { backupRepository } from "./backup";
import {
  captureWorkspace,
  cloudWorkspaceName,
  hydrateWorkspace,
  localWorkspaceName,
  readOwnerDevicePreferences,
  readVerifiedCloudWorkspace,
  verifyWorkspaceSession,
  type LocalWorkspaceCandidate,
  type WorkspaceAccess,
} from "./cloud-workspace";
import {
  commitWorkspaceSelection,
  downloadedWorkspaceSelection,
  legacyWorkspaceOwner,
} from "./local-workspace";
import { readWorkspaceReceipt } from "./local-workspace-migration";
import { createRepoContext, type RepoContext } from "./run";
import { checkpointKey, initialDigestKey } from "./sync-outbox";

export class WorkspaceReviewStale extends Error {
  constructor() {
    super("A workspace changed. Refresh the summaries before choosing again.");
  }
}

type VerifiedCloud = NonNullable<Awaited<ReturnType<typeof readVerifiedCloudWorkspace>>>;

export type WorkspaceConflictReview = {
  ownerId: string;
  local: LocalWorkspaceCandidate & { body: string; report: ReturnType<typeof workspaceReport> };
  cloud: Pick<VerifiedCloud, "id" | "digest" | "checkpoint"> & {
    report: ReturnType<typeof workspaceReport>;
  };
};

export function originalReviewLockScope({ local, ownerId }: WorkspaceConflictReview): AppLockScope {
  return {
    databaseName: local.name,
    ownerId: local.name === DB_NAME ? (local.legacyOwner ?? null) : ownerId,
  };
}

async function verifyCandidate(
  ownerId: string,
  candidate: LocalWorkspaceCandidate,
  access: WorkspaceAccess,
) {
  if (candidate.name !== localWorkspaceName(ownerId, candidate.legacyOwner))
    throw new WorkspaceReviewStale();
  const [binding, selection] = await Promise.all([
    legacyWorkspaceOwner(),
    downloadedWorkspaceSelection(ownerId),
  ]);
  access.check();
  if (binding !== candidate.legacyOwner || selection !== candidate.selection)
    throw new WorkspaceReviewStale();
}

async function withLocalSnapshot<T>(name: string, action: (ctx: RepoContext) => Promise<T>) {
  const db = new PanamDatabase(name);
  try {
    const ctx = createRepoContext(db);
    return await db.transaction("r", [...ALL_STORES], () => action(ctx));
  } finally {
    db.close();
  }
}

export async function reviewWorkspaceConflict(
  ownerId: string,
  candidate: LocalWorkspaceCandidate,
  access: WorkspaceAccess,
): Promise<WorkspaceConflictReview | null> {
  await verifyCandidate(ownerId, candidate, access);
  // The owner-validated status response distinguishes confirmed absence from lookup failures.
  const receipt = await readWorkspaceReceipt(ownerId, access);
  const remote = receipt ? await readVerifiedCloudWorkspace(ownerId, access) : null;
  if (
    receipt &&
    (!remote ||
      remote.id !== receipt.id ||
      (remote.checkpoint.revision === 0 &&
        (remote.initialDigest ?? remote.digest) !== receipt.digest))
  )
    throw new WorkspaceReviewStale();

  if (!remote) {
    await verifyCandidate(ownerId, candidate, access);
    await verifyWorkspaceSession(ownerId, access);
    return null;
  }

  const workspace = await withLocalSnapshot(candidate.name, captureWorkspace);
  await verifyCandidate(ownerId, candidate, access);
  await verifyWorkspaceSession(ownerId, access);
  return {
    ownerId,
    local: { ...candidate, body: workspaceText(workspace), report: workspaceReport(workspace) },
    cloud: {
      id: remote.id,
      digest: remote.digest,
      checkpoint: remote.checkpoint,
      report: workspaceReport(remote.workspace),
    },
  };
}

async function checkLocalSnapshot(ctx: RepoContext, review: WorkspaceConflictReview) {
  if (workspaceText(await captureWorkspace(ctx)) !== review.local.body)
    throw new WorkspaceReviewStale();
}

export async function exportReviewedOriginal(
  review: WorkspaceConflictReview,
  access: WorkspaceAccess,
  grant?: AppLockGrant | null,
) {
  const { ownerId, local } = review;
  await verifyWorkspaceSession(ownerId, access);
  await verifyCandidate(ownerId, local, access);
  const json = await withLocalSnapshot(local.name, async (ctx) => {
    await Dexie.waitFor(assertAppLockAccess(ctx, originalReviewLockScope(review), grant));
    await checkLocalSnapshot(ctx, review);
    access.check();
    return backupRepository(ctx).exportJson("v2");
  });
  await verifyCandidate(ownerId, local, access);
  await verifyWorkspaceSession(ownerId, access);
  return json;
}

async function recheckCloud(review: WorkspaceConflictReview, access: WorkspaceAccess) {
  const { ownerId, cloud } = review;
  const remote = await readVerifiedCloudWorkspace(ownerId, access);
  if (
    !remote ||
    remote.id !== cloud.id ||
    remote.digest !== cloud.digest ||
    remote.checkpoint.revision !== cloud.checkpoint.revision
  )
    throw new WorkspaceReviewStale();
  await verifyWorkspaceSession(ownerId, access);
  return remote;
}

async function withCloudMeta<T>(ownerId: string, inspect: (cache: PanamDatabase) => Promise<T>) {
  const cache = new PanamDatabase(cloudWorkspaceName(ownerId));
  try {
    return await cache.transaction("r", cache.meta, () => inspect(cache));
  } finally {
    cache.close();
  }
}

export async function selectReviewedWorkspace(
  review: WorkspaceConflictReview,
  useCloud: boolean,
  access: WorkspaceAccess,
) {
  const { ownerId, local, cloud } = review;
  await verifyWorkspaceSession(ownerId, access);
  await verifyCandidate(ownerId, local, access);
  const remote = await recheckCloud(review, access);
  let expected = local;
  if (useCloud) {
    await withLocalSnapshot(local.name, (ctx) => checkLocalSnapshot(ctx, review));
    await verifyCandidate(ownerId, local, access);
    if (local.selection === true) {
      // A stale selection must not activate the replica before this review commits.
      await withCloudMeta(ownerId, async (cache) => {
        const digest = await cache.meta.get(initialDigestKey);
        if (migrationDigest.safeParse(digest?.value).success) throw new WorkspaceReviewStale();
        if (
          !(await Dexie.waitFor(() => commitWorkspaceSelection(ownerId, local, undefined, access)))
        )
          throw new WorkspaceReviewStale();
      });
      expected = { ...local, selection: undefined };
    }
    const deviceSettings = await readOwnerDevicePreferences(ownerId, local, access);
    await hydrateWorkspace(
      ownerId,
      remote.workspace,
      remote.initialDigest ?? remote.digest,
      remote.checkpoint,
      access,
      deviceSettings,
    );
    await recheckCloud(review, access);
  }

  const commit = async () => {
    access.check();
    if (!(await commitWorkspaceSelection(ownerId, expected, useCloud, access)))
      throw new WorkspaceReviewStale();
  };

  await withLocalSnapshot(local.name, async (ctx) => {
    await checkLocalSnapshot(ctx, review);
    // Hold the original snapshot steady until the separate device binding commits.
    await Dexie.waitFor(() =>
      Dexie.ignoreTransaction(async () => {
        if (!useCloud) return commit();
        await withCloudMeta(ownerId, async (cache) => {
          const [initial, stored] = await cache.meta.bulkGet([initialDigestKey, checkpointKey]);
          const checkpoint = checkpointSchema.safeParse(stored?.value);
          if (
            !migrationDigest.safeParse(initial?.value).success ||
            !checkpoint.success ||
            checkpoint.data.epoch !== cloud.id ||
            checkpoint.data.revision > cloud.checkpoint.revision
          )
            throw new WorkspaceReviewStale();
          // An installed cache can contain pending changes. Check its identity without rewriting it.
          await Dexie.waitFor(commit);
        });
      }),
    );
  });
  access.check();
}
