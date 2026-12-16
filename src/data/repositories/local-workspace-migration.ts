import { hostedFetch } from "@/lib/hosted-integrations";
import { z } from "zod";

import {
  MIGRATION_CHUNK_BYTES,
  MIGRATION_MAX_BYTES,
  migrationProgress,
  sha256,
  workspaceReceiptSchema,
  type WorkspaceReceipt,
} from "../cloud/migration";
import { workspaceReport, workspaceText } from "../cloud/workspace";
import {
  downloadAndHydrateWorkspace,
  isDownloadedWorkspace,
  inspectLocalMigrationSource,
  verifyWorkspaceSession,
  withLocalMigrationSnapshot,
  WorkspaceSessionChanged,
  type WorkspaceAccess,
} from "./cloud-workspace";
import { legacyWorkspaceOwner } from "./local-workspace";
import type { RepoContext } from "./run";
import { settingsRepository } from "./settings";
import { pickSettings, settingsFields, type DeviceSettings } from "../settings-boundary";

const endpoint = "/api/workspace/migration";
const statusSchema = z.object({ ownerId: z.uuid(), committed: workspaceReceiptSchema.nullable() });
const committedSchema = workspaceReceiptSchema.extend({ reconciled: z.literal(true) });
const progressSchema = migrationProgress.extend({ committed: committedSchema.optional() });
const chunkSchema = z.object({ received: z.number().int().nonnegative() });

async function request(path: string, access: WorkspaceAccess, init?: RequestInit) {
  access.check();
  const response = await hostedFetch(path, {
    cache: "no-store",
    credentials: "same-origin",
    redirect: "error",
    signal: access.signal,
    ...init,
  });
  access.check();
  if (response.status === 401) throw new WorkspaceSessionChanged(true);
  const payload: unknown = await response.json().catch(() => null);
  access.check();
  if (!response.ok) {
    const error = z.object({ error: z.string() }).safeParse(payload);
    throw new Error(error.success ? error.data.error : "The workspace request failed. Try again.");
  }
  return payload;
}

export async function readWorkspaceReceipt(ownerId: string, access: WorkspaceAccess) {
  const status = statusSchema.parse(await request("/api/workspace/status", access));
  if (status.ownerId !== ownerId) throw new WorkspaceSessionChanged(false);
  return status.committed;
}

export async function canOfferLocalMigration(
  ctx: RepoContext,
  ownerId: string,
  access: WorkspaceAccess,
) {
  return (
    !isDownloadedWorkspace(ctx, ownerId) &&
    (await inspectLocalMigrationSource(ctx)) === "records" &&
    !(await readWorkspaceReceipt(ownerId, access))
  );
}

async function verifySource(ctx: RepoContext, ownerId: string, access: WorkspaceAccess) {
  await verifyWorkspaceSession(ownerId, access);
  const legacyOwner = await legacyWorkspaceOwner();
  access.check();
  const authorizedSource =
    legacyOwner === ownerId ? "panam" : legacyOwner ? `panam-owner-${ownerId}` : null;
  if (ctx.db.name !== authorizedSource) throw new Error("The local workspace changed.");
}

export async function reviewLocalMigration(
  ctx: RepoContext,
  ownerId: string,
  access: WorkspaceAccess,
) {
  await verifySource(ctx, ownerId, access);
  if (await readWorkspaceReceipt(ownerId, access))
    throw new Error("This account already has a cloud workspace. Both copies were kept.");
  return withLocalMigrationSnapshot(ctx, (workspace) => {
    access.check();
    const body = workspaceText(workspace);
    if (new TextEncoder().encode(body).byteLength > MIGRATION_MAX_BYTES)
      throw new Error("This workspace exceeds the 24 MiB staged migration limit.");
    return { body, report: workspaceReport(workspace) };
  });
}

export async function installWorkspaceReceipt(
  ownerId: string,
  receipt: WorkspaceReceipt,
  access: WorkspaceAccess,
  deviceSettings?: DeviceSettings,
) {
  if (
    (await downloadAndHydrateWorkspace(ownerId, access, undefined, receipt, deviceSettings)) !==
    "installed"
  )
    throw new Error("The cloud workspace is not available yet. Try again.");
}

export async function publishReviewedWorkspace(
  ctx: RepoContext,
  ownerId: string,
  body: string,
  access: WorkspaceAccess,
  progress: (label: string, cancellable: boolean) => void,
) {
  const bytes = new TextEncoder().encode(body);
  if (bytes.byteLength > MIGRATION_MAX_BYTES)
    throw new Error("This workspace exceeds the 24 MiB staged migration limit.");
  const digest = await sha256(bytes);
  function checkReviewedSnapshot(workspace: Parameters<typeof workspaceText>[0]) {
    access.check();
    if (workspaceText(workspace) !== body)
      throw new Error("Local records changed. Review a new preview before uploading.");
  }

  await verifySource(ctx, ownerId, access);
  await withLocalMigrationSnapshot(ctx, checkReviewedSnapshot);
  let committed = await readWorkspaceReceipt(ownerId, access);
  const headers = { "X-Panam-Workspace-Owner": ownerId };
  if (!committed) {
    const stage = progressSchema.parse(
      await request(endpoint + "/start", access, {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ digest, bytes: bytes.length }),
      }),
    );
    committed = stage.committed ?? null;
    const received = new Set(stage.received);
    const chunks = Math.ceil(bytes.length / MIGRATION_CHUNK_BYTES);
    if ([...received].some((ordinal) => ordinal >= chunks))
      throw new Error("The migration upload has invalid progress.");
    for (let ordinal = 0; !committed && ordinal < chunks; ordinal++) {
      if (received.has(ordinal)) continue;
      progress(`Uploading chunk ${ordinal + 1} of ${chunks}…`, true);
      const offset = ordinal * MIGRATION_CHUNK_BYTES;
      const body = bytes.slice(offset, offset + MIGRATION_CHUNK_BYTES);
      const payload = await request(`${endpoint}/${digest}/chunks/${ordinal}`, access, {
        method: "POST",
        body,
        headers: { ...headers, "X-Panam-Chunk-SHA256": await sha256(body) },
      });
      if (chunkSchema.parse(payload).received !== ordinal)
        throw new Error("The server did not acknowledge the current migration chunk.");
    }

    if (!committed) {
      await verifySource(ctx, ownerId, access);
      committed = await readWorkspaceReceipt(ownerId, access);
      if (!committed) {
        progress("Reconciling workspace…", false);
        const publication = await withLocalMigrationSnapshot(ctx, (workspace) => {
          checkReviewedSnapshot(workspace);
          // Issue the request before releasing the read lock. Never wait on HTTP inside IndexedDB.
          const result = request(`${endpoint}/${digest}/publish`, access, {
            method: "POST",
            headers,
          }).then(
            (value) => ({ value }),
            (error: unknown) => ({ error }),
          );
          return { result };
        });
        const result = await publication.result;
        access.check();
        if ("error" in result) throw result.error;
        committed = committedSchema.parse(result.value);
      }
    }
  }

  if (committed.digest !== digest)
    throw new Error(
      "The cloud receipt differs from the reviewed workspace. Both copies were kept.",
    );
  const authoritative = await readWorkspaceReceipt(ownerId, access);
  if (authoritative?.id !== committed.id || authoritative.digest !== digest)
    throw new Error("The cloud migration receipt could not be verified.");

  progress("Installing the verified cloud copy…", false);
  await verifySource(ctx, ownerId, access);
  const deviceSettings = pickSettings(await settingsRepository(ctx).get(), settingsFields.device);
  await installWorkspaceReceipt(ownerId, authoritative, access, deviceSettings);
  return authoritative;
}
