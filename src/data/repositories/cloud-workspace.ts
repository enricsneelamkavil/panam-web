import { hostedFetch } from "@/lib/hosted-integrations";
import Dexie from "dexie";
import { z } from "zod";

import { defaultSettings } from "@/domain/models/supporting";
import { presetCategoryDrafts } from "@/domain/services/category-seeding";
import { readCloudSession } from "@/lib/cloud-session";

import { importV2Backup } from "../backup/restore";
import { sortedStringify } from "../backup/json";
import {
  ownerWorkspace,
  validateWorkspace,
  workspaceTables,
  workspaceText,
  type Workspace,
} from "../cloud/workspace";
import { migrationDigest, sha256, type WorkspaceReceipt } from "../cloud/migration";
import { checkpointSchema, type Checkpoint } from "../cloud/sync";
import { appLockEnrollmentKey, appLockEnrollmentSchema } from "../db/app-lock-enrollment";
import { openDatabase } from "../db/open";
import { ALL_STORES, ENTITY_STORES, PanamDatabase } from "../db/schema";
import { pickSettings, settingsFields, type DeviceSettings } from "../settings-boundary";
import { seedPresetCategories } from "./category-seeding";
import {
  downloadedWorkspaceSelection,
  legacyWorkspaceOwner,
  selectDownloadedWorkspaceAutomatically,
} from "./local-workspace";
import { createRepoContext, write, type RepoContext } from "./run";

import {
  checkpointKey,
  cloudDatabaseName,
  conflictKey,
  initialDigestKey,
  parkedPrefix,
  queuePrefix,
} from "./sync-outbox";

export class WorkspaceSessionChanged extends Error {
  constructor(readonly signedOut: boolean) {
    super("The signed-in workspace changed.");
  }
}

export type WorkspaceAccess = { signal: AbortSignal; check: () => void };

export async function verifyWorkspaceSession(ownerId: string, { check, signal }: WorkspaceAccess) {
  check();
  const session = await readCloudSession(signal);
  check();
  if (!session || (session.expiresAt !== undefined && session.expiresAt <= Date.now()))
    throw new WorkspaceSessionChanged(true);
  if (session.ownerId !== ownerId) throw new WorkspaceSessionChanged(false);
}

const downloadSchema = z.object({
  ownerId: z.uuid(),
  id: z.uuid(),
  digest: migrationDigest,
  initialDigest: migrationDigest.optional(),
  workspace: z.unknown(),
  checkpoint: checkpointSchema,
});
const missingWorkspace = z.object({ error: z.literal("No cloud workspace has been migrated.") });

function workspaceRequest(signal: AbortSignal, init?: RequestInit) {
  return hostedFetch("/api/workspace", {
    cache: "no-store",
    credentials: "same-origin",
    redirect: "error",
    signal,
    ...init,
  });
}

export async function readVerifiedCloudWorkspace(ownerId: string, access: WorkspaceAccess) {
  access.check();
  const response = await workspaceRequest(access.signal);
  access.check();
  if (response.status === 401) throw new WorkspaceSessionChanged(true);
  if (response.status === 404 && missingWorkspace.safeParse(await response.json()).success) {
    access.check();
    return null;
  }
  if (!response.ok) throw new Error("The cloud workspace could not be downloaded. Try again.");

  const value = downloadSchema.parse(await response.json());
  access.check();
  if (value.ownerId !== ownerId) throw new WorkspaceSessionChanged(false);
  if (value.checkpoint.epoch !== value.id) throw new Error("Invalid cloud workspace checkpoint.");
  const workspace = validateWorkspace(value.workspace);
  const digest = await sha256(new TextEncoder().encode(workspaceText(workspace)));
  access.check();
  if (
    digest !== value.digest &&
    (await sha256(new TextEncoder().encode(sortedStringify(workspace)))) !== value.digest
  )
    throw new Error("The downloaded workspace checksum did not match.");
  access.check();
  return { ...value, workspace: ownerWorkspace(workspace) };
}

export async function downloadAndHydrateWorkspace(
  ownerId: string,
  access: WorkspaceAccess,
  candidate?: LocalCandidate,
  receipt?: WorkspaceReceipt,
  deviceSettings?: DeviceSettings,
) {
  const value = await readVerifiedCloudWorkspace(ownerId, access);
  if (!value) return "missing";
  if (
    receipt &&
    (value.id !== receipt.id ||
      (value.checkpoint.revision === 0 && (value.initialDigest ?? value.digest) !== receipt.digest))
  )
    throw new Error("The downloaded workspace did not match the migration receipt.");
  await verifyWorkspaceSession(ownerId, access);
  deviceSettings ??= candidate && (await readOwnerDevicePreferences(ownerId, candidate, access));
  const initialDigest = value.initialDigest ?? value.digest;
  const install = () =>
    hydrateWorkspace(
      ownerId,
      value.workspace,
      initialDigest,
      value.checkpoint,
      access,
      deviceSettings,
    );
  if (candidate?.selection === true) {
    const db = new PanamDatabase(candidate.name);
    try {
      // The old selection will become usable as soon as the installed digest commits.
      const installed = await db.transaction("r", [...ALL_STORES], async () => {
        if (await hasLocalRecords(db)) return false;
        access.check();
        await Dexie.waitFor(install);
        return true;
      });
      access.check();
      return installed ? "installed" : "local";
    } finally {
      db.close();
    }
  }
  await install();
  access.check();
  if (receipt) {
    const db = new PanamDatabase(cloudWorkspaceName(ownerId));
    try {
      const [digestRow, checkpointRow] = await db.transaction("r", db.meta, () =>
        db.meta.bulkGet([initialDigestKey, checkpointKey]),
      );
      access.check();
      const initial = migrationDigest.safeParse(digestRow?.value);
      const checkpoint = checkpointSchema.safeParse(checkpointRow?.value);
      const matches = checkpointRow
        ? checkpoint.success &&
          checkpoint.data.epoch === receipt.id &&
          (checkpoint.data.revision > 0 || initial.data === receipt.digest)
        : initial.data === receipt.digest;
      if (!initial.success || !matches)
        throw new Error("This device has a different installed workspace. Its records were kept.");
    } finally {
      db.close();
    }
  }
  return "installed";
}

async function snapshot(db: PanamDatabase, legacy = false) {
  const stores = Object.keys(workspaceTables) as (keyof typeof workspaceTables)[];
  const financial = Object.fromEntries(
    await Promise.all(stores.map(async (name) => [name, await db[name].toArray()])),
  );
  return validateWorkspace({
    version: 1,
    backup: { ...financial, settings: await db.settings.get("app") },
    importBatches: await db.importBatches.toArray(),
    importCandidates: await db.importCandidates.toArray(),
    jobRuns: legacy ? await db.jobRuns.toArray() : [],
    syncLog: await db.syncLog.toArray(),
  });
}

export function captureWorkspace({ db }: RepoContext) {
  return db.transaction("r", [...ALL_STORES], async () => ownerWorkspace(await snapshot(db)));
}

/** Used only to verify pre-CL10.2 revision-zero enrollment receipts. */
export async function captureLegacyWorkspaceText({ db }: RepoContext) {
  try {
    return await db.transaction("r", [...ALL_STORES], async () =>
      workspaceText(await snapshot(db, true), true),
    );
  } catch {
    return null;
  }
}

export const cloudWorkspaceName = cloudDatabaseName;

export async function hydrateWorkspace(
  ownerId: string,
  workspace: Workspace,
  digest: string,
  checkpoint?: Checkpoint,
  access?: WorkspaceAccess,
  deviceSettings?: DeviceSettings,
) {
  const db = new PanamDatabase(cloudWorkspaceName(ownerId));
  const ctx = createRepoContext(db);
  let abort: (() => void) | undefined;
  try {
    await write(ctx, async () => {
      access?.check();
      if (access) {
        const tx = Dexie.currentTransaction!;
        abort = () => {
          if (tx.active) tx.abort();
        };
        access.signal.addEventListener("abort", abort);
      }
      const installed = await db.meta.get(initialDigestKey);
      if (
        installed &&
        ((checkpoint && (!access || migrationDigest.safeParse(installed.value).success)) ||
          installed.value === digest)
      )
        return;
      await assertEmptyCloudTarget(db);
      access?.check();
      if (deviceSettings && !(await db.settings.get("app")))
        await db.settings.put({ ...defaultSettings(ctx.now()), ...deviceSettings });
      const restored = await importV2Backup(db, {
        ...workspace.backup,
        schemaVersion: 2,
        exportedAt: 0,
        deviceId: "cloud-workspace",
      });
      if (!restored.ok) throw new Error(restored.error.message);
      await db.importBatches.bulkAdd(workspace.importBatches);
      await db.importCandidates.bulkAdd(workspace.importCandidates);
      await db.syncLog.bulkAdd(workspace.syncLog);
      if (workspaceText(await snapshot(db)) !== workspaceText(workspace)) {
        throw new Error("The downloaded workspace failed the local integrity check.");
      }
      access?.check();
      await db.meta.add({ key: initialDigestKey, value: digest });
      if (checkpoint) await db.meta.add({ key: checkpointKey, value: checkpoint });
      access?.check();
    });
  } finally {
    if (abort) access?.signal.removeEventListener("abort", abort);
    db.close();
  }
}

async function assertEmptyCloudTarget(db: PanamDatabase) {
  for (const store of ALL_STORES) {
    if (store === "jobRuns") continue;
    if (store === "settings" && !(await db.settings.where(":id").notEqual("app").count())) continue;
    if (store === "meta") {
      const metadata = await db.meta.toArray();
      const safe = metadata.every(({ key, value }) => {
        if (key === "schemaVersion") return Number.isInteger(value);
        const marker = appLockEnrollmentSchema.safeParse(value);
        return (
          key === appLockEnrollmentKey && marker.success && marker.data.status === "unenrolled"
        );
      });
      if (safe) continue;
    }
    if (await db.table(store).count())
      throw new Error("This device already has a cloud copy. Its data was kept.");
  }
}

/** Access requires a successfully installed owner cache. */
export async function hasDownloadedWorkspace(ownerId: string) {
  const db = new PanamDatabase(cloudWorkspaceName(ownerId));
  try {
    return migrationDigest.safeParse((await db.meta.get(initialDigestKey))?.value).success;
  } finally {
    db.close();
  }
}

export function isDownloadedWorkspace(ctx: RepoContext, ownerId: string) {
  return ctx.db.name === cloudWorkspaceName(ownerId);
}

const presets = new Map(presetCategoryDrafts(0).map((preset) => [preset.name, preset]));

async function hasLocalRecords(db: PanamDatabase) {
  const counts = await Promise.all(
    [
      ...ENTITY_STORES.filter((store) => store !== "categories"),
      "importBatches",
      "importCandidates",
    ].map((store) => db.table(store).count()),
  );
  if (counts.some((count) => count > 0)) return true;
  const categories = await db.categories.toArray();
  const names = new Set(categories.map(({ name }) => name));
  if (
    (categories.length > 0 && categories.length !== presets.size) ||
    names.size !== categories.length ||
    categories.some((row) => {
      const preset = presets.get(row.name);
      return (
        !preset ||
        !row.isPreset ||
        row.deletedAt !== undefined ||
        row.groupName !== undefined ||
        row.icon !== preset.icon ||
        row.colorIndex !== preset.colorIndex
      );
    })
  )
    return true;
  const categoryIds = new Set(categories.map(({ id }) => id));
  return Boolean(
    (await pendingWorkspaceWork(db)).some(Boolean) ||
    (await db.syncLog
      .filter(
        (row) =>
          row.entity !== "categories" || row.op !== "upsert" || !categoryIds.has(row.entityId),
      )
      .first()),
  );
}

function pendingWorkspaceWork(db: PanamDatabase) {
  return Promise.all([
    db.meta.get(conflictKey),
    db.meta.where(":id").startsWithAnyOf(queuePrefix, parkedPrefix).first(),
  ]);
}

export function inspectLocalMigrationSource({ db }: RepoContext) {
  return db.transaction("r", [...ALL_STORES], async () => {
    if ((await pendingWorkspaceWork(db)).some(Boolean)) return "pending";
    return (await hasLocalRecords(db)) ? "records" : "empty";
  });
}

export async function withLocalMigrationSnapshot<T>(
  { db }: RepoContext,
  inspect: (workspace: Workspace) => T,
) {
  return db.transaction("r", [...ALL_STORES], async () => {
    if ((await pendingWorkspaceWork(db)).some(Boolean))
      throw new Error(
        "This workspace has pending sync changes or conflicts that must be resolved first.",
      );
    if (!(await hasLocalRecords(db)))
      throw new Error("There are no local financial records to migrate.");
    return inspect(ownerWorkspace(await snapshot(db)));
  });
}

export async function localWorkspaceIsEmpty(name: string) {
  const db = new PanamDatabase(name);
  try {
    return await db.transaction("r", [...ALL_STORES], async () => !(await hasLocalRecords(db)));
  } finally {
    db.close();
  }
}

export type LocalWorkspaceCandidate = {
  name: string;
  legacyOwner: string | undefined;
  selection: boolean | undefined;
};

type LocalCandidate = LocalWorkspaceCandidate & { selection: true | undefined };

export function localWorkspaceName(ownerId: string, legacyOwner: string | undefined) {
  return legacyOwner && legacyOwner !== ownerId ? `panam-owner-${ownerId}` : "panam";
}

export async function readOwnerDevicePreferences(
  ownerId: string,
  candidate: LocalWorkspaceCandidate,
  access: WorkspaceAccess,
) {
  const binding = await legacyWorkspaceOwner();
  access.check();
  if (
    !binding ||
    binding !== candidate.legacyOwner ||
    candidate.name !== localWorkspaceName(ownerId, binding)
  )
    return undefined;
  const db = new PanamDatabase(candidate.name);
  try {
    const settings = await db.settings.get("app");
    access.check();
    return settings && pickSettings(settings, settingsFields.device);
  } finally {
    db.close();
  }
}

export async function selectHydratedWorkspace(
  ownerId: string,
  { name, legacyOwner, selection }: LocalCandidate,
  access: WorkspaceAccess,
) {
  const db = new PanamDatabase(name);
  try {
    return await db.transaction("r", [...ALL_STORES], async () => {
      if (await hasLocalRecords(db)) return false;
      access.check();
      // Keep other tabs from changing the candidate while committing its selection.
      const selected = await Dexie.waitFor(() =>
        selectDownloadedWorkspaceAutomatically(
          ownerId,
          selection,
          legacyOwner,
          access.signal,
          access.check,
        ),
      );
      if (!selected) throw new Error("The workspace selection changed.");
      return true;
    });
  } finally {
    db.close();
  }
}

/** Called only after the authenticated workspace endpoint confirms absence. */
export async function bootstrapEmptyWorkspace(
  ownerId: string,
  candidate: LocalCandidate,
  access: WorkspaceAccess,
) {
  const { name, legacyOwner, selection } = candidate;
  access.check();
  const opened = await openDatabase({ name });
  if (!opened.ok) throw new Error(opened.error.message);
  const { db } = opened.value;
  try {
    const ctx = createRepoContext(db);
    const seeded = await write(ctx, async () => {
      access.check();
      if (await hasLocalRecords(db)) return false;
      access.check();
      await seedPresetCategories(ctx);
      access.check();
      return true;
    });
    access.check();
    if (!seeded) return "local";

    await verifyWorkspaceSession(ownerId, access);
    const [binding, currentSelection] = await Promise.all([
      legacyWorkspaceOwner(),
      downloadedWorkspaceSelection(ownerId),
    ]);
    access.check();
    if (binding !== legacyOwner || currentSelection !== selection)
      throw new Error("The workspace selection changed.");

    const target = new PanamDatabase(cloudWorkspaceName(ownerId));
    try {
      const installed = await target.transaction("r", [...ALL_STORES], async () => {
        if (migrationDigest.safeParse((await target.meta.get(initialDigestKey))?.value).success)
          return true;
        await assertEmptyCloudTarget(target);
        return false;
      });
      access.check();
      if (installed) return "installed";
    } finally {
      target.close();
    }
    access.check();
    const publication = await db.transaction("r", [...ALL_STORES], async () => {
      if (await hasLocalRecords(db)) return null;
      const workspace = await captureWorkspace(ctx);
      const body = workspaceText({
        ...workspace,
        backup: {
          ...workspace.backup,
          settings: legacyOwner ? workspace.backup.settings : defaultSettings(ctx.now()),
        },
        syncLog: [],
      });
      access.check();
      // Dispatch while local writes are excluded. Do not keep the transaction open for HTTP.
      const result = workspaceRequest(access.signal, {
        method: "POST",
        headers: { "content-type": "application/json", "x-panam-workspace-owner": ownerId },
        body,
      }).then(
        (response) => ({ response }),
        (error: unknown) => ({ error }),
      );
      return { result };
    });
    access.check();
    if (!publication) return "local";
    const result = await publication.result;
    access.check();
    if ("error" in result) throw result.error;
    const { response } = result;
    if (response.status === 401) throw new WorkspaceSessionChanged(true);
    if (!response.ok && response.status !== 409)
      throw new Error("An empty cloud workspace could not be created. Try again.");
  } finally {
    db.close();
  }

  // A concurrent initializer can win the server lock. GET is authoritative in both cases.
  const result = await downloadAndHydrateWorkspace(ownerId, access, candidate);
  if (result === "missing") throw new Error("The cloud workspace is not available yet. Try again.");
  return result;
}
