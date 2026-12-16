import { z } from "zod";

import { ALL_STORES, type PanamDatabase } from "../db/schema";
import { checkpointSchema, pullSchema } from "../cloud/sync";
import { payloadSchema } from "../backup/v2";
import { sortedStringify } from "../backup/json";
import { sha256 } from "../cloud/migration";
import { workspaceText } from "../cloud/workspace";
import { captureLegacyWorkspaceText, captureWorkspace } from "./cloud-workspace";
import { rebuildEvents } from "./events";
import type { RepoContext } from "./run";
import { putOwnerSettings } from "./settings";
import { tryRebaseOwnerSettings } from "./sync-review";
import {
  checkpointKey,
  archivePrefix,
  cloudDatabaseName,
  conflictKey,
  queuePrefix,
  orderKey,
  parkedPrefix,
  projectUnsubmittedCommand,
  type QueuedCommand,
} from "./sync-outbox";
import { hostedIntegrationsDisabled } from "@/lib/hosted-integrations";
import { newId } from "@/lib/ids";

export type SyncResult = "synced" | "pending" | "conflict" | "session" | "blocked";

function firstQueued(db: PanamDatabase) {
  return db.meta.where(":id").startsWith(queuePrefix).first();
}

const conflict = z.object({
  conflict: checkpointSchema,
  statementApprovalRejected: z.literal(true).optional(),
});
const acknowledgement = z.object({ acknowledged: checkpointSchema });

type Transport = typeof fetch;

export async function syncWorkspace(
  ctx: RepoContext,
  ownerId: string,
  signal: AbortSignal,
  transport: Transport = fetch,
): Promise<SyncResult> {
  if (hostedIntegrationsDisabled) return "blocked";
  const { db } = ctx;
  if (db.name !== cloudDatabaseName(ownerId)) return "session";
  async function request(path: string, method = "GET", body?: object) {
    const response = await transport(path, {
      signal,
      cache: "no-store",
      credentials: "same-origin",
      method,
      headers: {
        "x-panam-workspace-owner": ownerId,
        ...(body ? { "content-type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return response;
  }

  async function enrollLegacyCopy() {
    const response = await request("/api/workspace/status");
    if (!response.ok) return resultFor(response);
    const status = z
      .object({
        ownerId: z.uuid(),
        committed: z.object({ id: z.uuid(), digest: z.string() }),
      })
      .parse(await response.json());
    if (status.ownerId !== ownerId) return "session";
    const before = workspaceText(await captureWorkspace(ctx));
    const encoder = new TextEncoder();
    const digest = await sha256(encoder.encode(before));
    const legacy =
      digest === status.committed.digest ? null : await captureLegacyWorkspaceText(ctx);
    const matches =
      digest === status.committed.digest ||
      (legacy !== null && (await sha256(encoder.encode(legacy))) === status.committed.digest);
    return db.transaction("rw", [...ALL_STORES], async () => {
      signal.throwIfAborted();
      if (await db.meta.get(checkpointKey)) return "pending";
      if (
        !matches ||
        (await firstQueued(db)) ||
        workspaceText(await captureWorkspace(ctx)) !== before ||
        (legacy !== null && (await captureLegacyWorkspaceText(ctx)) !== legacy)
      ) {
        await db.meta.put({
          key: conflictKey,
          value: { reason: "unenrolled-local-edits", initial: status.committed },
        });
        return "conflict";
      }
      await db.meta.put({ key: checkpointKey, value: { epoch: status.committed.id, revision: 0 } });
      return "pending";
    });
  }

  // Bound each pass so foreground work and retries can yield between batches.
  for (let step = 0; step < 8; step++) {
    signal.throwIfAborted();
    const state = await db.transaction("rw", db.meta, async () => {
      const savedConflict = await db.meta.get(conflictKey);
      if (savedConflict) {
        const { ownerSettings } = z
          .object({ ownerSettings: z.boolean().optional() })
          .parse(savedConflict.value);
        return { kind: "conflict", ownerSettings } as const;
      }
      const saved = await db.meta.get(checkpointKey);
      if (!saved) return { kind: "enroll" } as const;
      const base = checkpointSchema.parse(saved.value);
      const item = await firstQueued(db);
      if (!item) return { kind: "pull", base } as const;
      const queued = item.value as QueuedCommand;
      if (queued.base)
        return { kind: "push", key: item.key, command: { ...queued, base: queued.base } } as const;
      const projected = projectUnsubmittedCommand(queued);
      if (!projected) {
        await db.meta.put({ key: conflictKey, value: { reason: "legacy-settings-preimage" } });
        return { kind: "conflict", ownerSettings: false } as const;
      }
      if (sortedStringify(projected) !== sortedStringify(queued))
        await db.meta.add({
          key: archivePrefix + newId(),
          value: { at: ctx.now(), commands: [queued] },
        });
      if (!projected.changes.length) {
        await db.meta.delete(item.key);
        return { kind: "continue" } as const;
      }
      const command = { ...projected, base };
      // Persist the exact request before sending. Another tab or a restart can retry it.
      await db.meta.put({ key: item.key, value: command });
      return { kind: "push", key: item.key, command } as const;
    });
    if (state.kind === "continue") continue;
    if (state.kind === "conflict") {
      if (state.ownerSettings && (await tryRebaseOwnerSettings(ctx, ownerId, transport, signal)))
        continue;
      return "conflict";
    }
    if (state.kind === "enroll") {
      const result = await enrollLegacyCopy();
      if (result !== "pending") return result;
      continue;
    }
    const base = state.kind === "push" ? state.command.base : state.base;
    const response =
      state.kind === "push"
        ? await request("/api/sync/push", "POST", {
            version: state.command.version,
            id: state.command.id,
            base: state.command.base,
            changes: state.command.changes,
          })
        : await request(`/api/sync/pull?epoch=${base.epoch}&after=${base.revision}`);
    if (!response.ok) return resultFor(response);
    const payload: unknown = await response.json();
    const rejected = conflict.safeParse(payload);
    const result = await db.transaction("rw", [...ALL_STORES], async () => {
      signal.throwIfAborted();
      const current = checkpointSchema.parse((await db.meta.get(checkpointKey))?.value);
      if (current.epoch !== base.epoch || current.revision !== base.revision) return "pending";
      if (state.kind === "push") {
        const item = await db.meta.get(state.key);
        if ((item?.value as QueuedCommand | undefined)?.id !== state.command.id) return "pending";
      }
      if (rejected.success) {
        if (state.kind === "push" && rejected.data.statementApprovalRejected)
          await db.meta.put({
            key: state.key,
            value: { ...state.command, statementApprovalRejected: true },
          });
        const ownerSettings =
          state.kind === "push" &&
          !rejected.data.statementApprovalRejected &&
          rejected.data.conflict.epoch === base.epoch &&
          rejected.data.conflict.revision > base.revision &&
          state.command.changes.every(({ store }) => store === "settings");
        await db.meta.put({
          key: conflictKey,
          value: {
            local: base,
            server: rejected.data.conflict,
            ...(ownerSettings && { ownerSettings }),
          },
        });
        return ownerSettings ? "pending" : "conflict";
      }
      if (state.kind === "push") {
        const { acknowledged } = acknowledgement.parse(payload);
        if (acknowledged.epoch !== base.epoch || acknowledged.revision !== base.revision + 1)
          throw new Error("Invalid sync acknowledgement.");
        await db.meta.delete(state.key);
        await db.meta.put({ key: checkpointKey, value: acknowledged });
        return "pending";
      }
      if (await firstQueued(db)) return "pending";

      const page = pullSchema.parse(payload);
      if (page.epoch !== base.epoch || (page.more && !page.commits.length))
        throw new Error("Invalid sync cursor.");
      let revision = base.revision;
      let rebuild = false;
      for (const commit of page.commits) {
        if (commit.revision !== ++revision) throw new Error("Sync changes are out of order.");
        for (const { id, row, store } of commit.changes) {
          if (store === "jobRuns") continue;
          if (store === "settings") {
            if (id !== "app") throw new Error("Invalid settings ID.");
            await putOwnerSettings(ctx, payloadSchema.shape.settings.parse(row));
            continue;
          }
          const table = db.table(store);
          if (row) await table.put(row);
          else await table.delete(id);
          if (store !== "importBatches" && store !== "importCandidates" && store !== "syncLog")
            rebuild = true;
        }
      }
      if (rebuild) await rebuildEvents(ctx);
      if (revision !== base.revision)
        await db.meta.put({ key: checkpointKey, value: { epoch: base.epoch, revision } });
      return page.more ? "pending" : "synced";
    });
    if (result !== "pending") return result;
  }
  return "pending";
}

function resultFor(response: Response): SyncResult {
  if (response.status === 401 || response.status === 409) return "session";
  if ([400, 404, 413, 415, 422].includes(response.status)) return "blocked";
  throw new Error("Sync temporarily unavailable.");
}

export async function hasQueuedWorkspaceChanges(ctx: RepoContext) {
  const { db } = ctx;
  return db.transaction("r", db.meta, async () =>
    Boolean((await firstQueued(db)) || (await syncQueueStatus(ctx)).review),
  );
}

export async function syncQueueStatus({ db }: RepoContext) {
  return {
    order: Number((await db.meta.get(orderKey))?.value ?? 0),
    review:
      Boolean(await db.meta.get(conflictKey)) ||
      (await db.meta.where(":id").startsWith(parkedPrefix).count()) > 0,
  };
}
