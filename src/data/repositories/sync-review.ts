import { requireHostedIntegrations } from "@/lib/hosted-integrations";
import { z } from "zod";

import { sortedStringify } from "../backup/json";
import { sha256 } from "../cloud/migration";
import { checkpointSchema, syncStores, changeSchema, type Change } from "../cloud/sync";
import {
  validateWorkspace,
  workspaceTables,
  workspaceText,
  type Workspace,
} from "../cloud/workspace";
import { ALL_STORES } from "../db/schema";
import { newId } from "@/lib/ids";
import { payloadSchema } from "../backup/v2";
import { mergeOwnerSettings, portableSettings } from "../settings-boundary";
import { captureWorkspace } from "./cloud-workspace";
import { isEventProjectionSource, rebuildEvents } from "./events";
import type { RepoContext } from "./run";
import { putOwnerSettings } from "./settings";
import {
  archivePrefix,
  checkpointKey,
  conflictKey,
  isCloudDatabase,
  cloudDatabaseName,
  orderKey,
  parkedPrefix,
  queuePrefix,
  type QueuedCommand,
} from "./sync-outbox";

const responseSchema = z.object({
  ownerId: z.uuid(),
  digest: z.string(),
  checkpoint: checkpointSchema,
  workspace: z.unknown(),
  tombstones: z.array(changeSchema.pick({ store: true, id: true })),
  changedIds: z.array(z.string()),
});
const keyOf = ({ store, id }: Pick<Change, "store" | "id">) => JSON.stringify([store, id]);
const same = (left: unknown, right: unknown) => sortedStringify(left) === sortedStringify(right);
type Row = NonNullable<Change["row"]>;
type Rows = Map<string, Change>;
type QueueItem = { key: string; command: QueuedCommand; parked: boolean };

function asRows(workspace: Workspace): Rows {
  const rows: Rows = new Map();
  for (const store of syncStores) {
    const values =
      store === "settings"
        ? [portableSettings(workspace.backup.settings)]
        : store in workspaceTables
          ? workspace.backup[store as keyof typeof workspaceTables]
          : workspace[store as "importBatches" | "importCandidates" | "syncLog"];
    for (const value of values) {
      const row = JSON.parse(JSON.stringify(value)) as Row;
      const change = { store, id: value.id, row };
      rows.set(keyOf(change), change);
    }
  }
  return rows;
}

function validateRows(rows: Rows) {
  const backup: Record<string, unknown> = {};
  const extra: Record<string, unknown> = {};
  for (const store of syncStores) {
    if (store === "settings") backup.settings = rows.get(keyOf({ store, id: "app" }))?.row;
    else if (store in workspaceTables) backup[store] = [];
    else extra[store] = [];
  }
  for (const { store, row } of rows.values()) {
    if (store !== "settings" && row) {
      const list = (store in workspaceTables ? backup : extra)[store] as Row[];
      list.push(row);
    }
  }
  validateWorkspace({ version: 1, backup, jobRuns: [], ...extra });
}

function setRow(rows: Rows, change: Change) {
  if (change.row) rows.set(keyOf(change), change);
  else rows.delete(keyOf(change));
}

function stringValues(value: unknown, visit: (entry: string) => void) {
  if (typeof value === "string") visit(value);
  else if (value && typeof value === "object") {
    for (const item of Object.values(value)) stringValues(item, visit);
  }
}

// Link commands through both the IDs they write and references present in their preimages or postimages.
function groupCommands(queue: QueueItem[]) {
  const producers = new Map<string, Set<number>>();
  const parent = queue.map((_, index) => index);
  function root(index: number): number {
    while (parent[index] !== index) index = parent[index]!;
    return index;
  }
  function link(a: number, b: number) {
    parent[root(a)] = root(b);
  }
  for (const [index, item] of queue.entries()) {
    for (const { id } of item.command.changes) {
      const peers = producers.get(id) ?? new Set();
      peers.add(index);
      producers.set(id, peers);
    }
  }
  for (const [index, { command }] of queue.entries()) {
    for (const change of [...command.changes, ...(command.before ?? [])]) {
      const linkReference = (value: string) => {
        for (const peer of producers.get(value) ?? []) link(index, peer);
      };
      linkReference(change.id);
      stringValues(change.row, linkReference);
    }
  }
  const groups = new Map<number, QueueItem[]>();
  for (const [index, item] of queue.entries()) {
    const id = root(index);
    const group = groups.get(id) ?? [];
    group.push(item);
    groups.set(id, group);
  }
  return [...groups.values()];
}

const safeOverlaps = new Set([
  "updatedAt",
  "name",
  "note",
  "icon",
  "groupName",
  "colorIndex",
  "logoImage",
  "cardArtwork",
]);

function merge(change: Change, before: Change | undefined, cloud: Change["row"], deleted: boolean) {
  if (change.row && deleted) return { error: "The cloud record was deleted." } as const;
  if (change.store === "settings") {
    const codec = payloadSchema.shape.settings;
    const local = codec.safeParse(change.row);
    const remote = codec.safeParse(cloud);
    if (!local.success || !remote.success)
      return { error: "The saved preferences cannot be reapplied safely." } as const;
    const previous = codec.safeParse(before?.row);
    if (!previous.success) {
      return same(portableSettings(local.data), portableSettings(remote.data))
        ? { row: cloud, needsReview: true }
        : ({ error: "These preferences have no confirmed starting values." } as const);
    }
    const { row, overlaps } = mergeOwnerSettings(previous.data, local.data, remote.data);
    return {
      row,
      needsReview: overlaps,
    };
  }
  if (same(change.row, cloud)) return { row: cloud, needsReview: true };
  if (!before) return { error: "This edit predates conflict tracking." } as const;
  if (same(before.row, cloud)) return { row: change.row, needsReview: false };
  if (!cloud || cloud.deletedAt !== undefined)
    return { error: "The cloud record was deleted." } as const;
  const previous = before.row;
  const local = change.row;
  if (!previous) return { error: "A record with this ID already exists in the cloud." } as const;
  const changedFields = (next: Row) =>
    [...new Set([...Object.keys(previous), ...Object.keys(next)])].filter(
      (field) => !same(previous[field], next[field]),
    );
  const cloudChangedMaterial = changedFields(cloud).some((field) => !safeOverlaps.has(field));
  const localFields = local ? changedFields(local) : [];
  if (cloudChangedMaterial && (!local || localFields.some((field) => !safeOverlaps.has(field))))
    return {
      error: "Concurrent financial or relationship changes require a new operation.",
    } as const;
  if (!local) return { row: null, needsReview: true };
  const row = { ...cloud };
  for (const field of localFields) {
    const value = local[field];
    if (value === undefined) delete row[field];
    else row[field] = value;
  }
  return { row, needsReview: true };
}

function involvesSharedLimit(change: Change) {
  return change.store === "creditLimitGroups" || change.creditLimitMembership !== undefined ||
    (change.store === "accounts" && change.row?.creditLimitGroupId !== undefined);
}

function analyzeGroup(
  items: QueueItem[],
  baseline: Rows,
  tombstones: Set<string>,
  changedIds: Set<string>,
) {
  const working = new Map(baseline);
  const rebased: QueuedCommand[] = [];
  let reason = "";
  const sharedLimit = items.some(({ command }) =>
    [...command.changes, ...(command.before ?? [])].some(involvesSharedLimit),
  );
  let needsReview = items.some((item) => item.parked);
  for (const { command } of items) {
    const changes: Change[] = [];
    const before: Change[] = [];
    for (const change of command.changes) {
      if (change.store === "jobRuns") continue;
      const target = change.store === "accounts" ? change.row?.creditLimitGroupId : undefined;
      if (typeof target === "string" && tombstones.has(keyOf({ store: "creditLimitGroups", id: target }))) {
        reason = "The shared credit-limit group was deleted.";
        break;
      }
      const beforeRow = command.before?.find((entry) => keyOf(entry) === keyOf(change));
      const cloud = working.get(keyOf(change))?.row ?? null;
      const result = merge(change, beforeRow, cloud, tombstones.has(keyOf(change)));
      if ("error" in result) {
        reason = result.error;
        break;
      }
      needsReview ||= result.needsReview;
      if (same(result.row, cloud)) continue;
      before.push({ store: change.store, id: change.id, row: cloud });
      changes.push({ ...change, row: result.row });
    }
    if (reason) break;
    for (const change of changes) setRow(working, change);
    if (sharedLimit) {
      try {
        validateRows(working);
      } catch {
        reason = "The combined changes would leave invalid financial records or references.";
        break;
      }
    }
    if (changes.length) rebased.push({ version: 1, id: command.id, changes, before });
  }
  const written = new Set(items.flatMap(({ command }) => command.changes.map(({ id }) => id)));
  let staleDependency = items.some(({ command }) => command.staleDependency);
  for (const { command } of items) {
    for (const { store, row } of [...command.changes, ...(command.before ?? [])]) {
      if (store === "jobRuns" || store === "settings") continue;
      stringValues(row, (id) => {
        if (changedIds.has(id) && !written.has(id)) staleDependency = true;
      });
    }
  }
  if (!reason && staleDependency)
    reason = "A related cloud record changed. Review it before creating a new operation.";
  if (!reason) {
    try {
      validateRows(working);
    } catch {
      reason = "The combined changes would leave invalid financial records or references.";
    }
  }
  if (items.some(({ command }) => command.statementApprovalRejected))
    reason = "Review this statement in authenticated Financial Imports. Keeping the cloud version archives the earlier local approval.";
  const differences = new Map<string, { local: Change; cloud: Row | null }>();
  for (const { command } of items) {
    for (const local of command.changes) {
      if (local.store === "jobRuns") continue;
      let row = local.row;
      if (local.store === "settings") {
        const parsed = payloadSchema.shape.settings.safeParse(row);
        row = parsed.success ? portableSettings(parsed.data) : null;
      }
      differences.set(keyOf(local), {
        local: { ...local, row },
        cloud: baseline.get(keyOf(local))?.row ?? null,
      });
    }
  }
  return {
    id: items[0]!.command.id,
    items,
    rebased: sharedLimit && reason ? [] : rebased,
    requiresChoice: needsReview || Boolean(reason),
    staleDependency,
    reason,
    differences: [...differences.values()],
  };
}

async function readQueue({ db }: RepoContext) {
  const active = await db.meta.where(":id").startsWith(queuePrefix).toArray();
  const parked = await db.meta.where(":id").startsWith(parkedPrefix).toArray();
  return [...active, ...parked]
    .sort((a, b) => a.key.split(".").at(-1)!.localeCompare(b.key.split(".").at(-1)!))
    .map(({ key, value }) => ({
      key,
      command: value as QueuedCommand,
      parked: key.startsWith(parkedPrefix),
    }));
}

async function readState(ctx: RepoContext) {
  const { db } = ctx;
  return db.transaction("r", [...ALL_STORES], async () => {
    const queue = await readQueue(ctx);
    const marker = (await db.meta.get(conflictKey))?.value;
    const checkpoint = (await db.meta.get(checkpointKey))?.value;
    const snapshot = !checkpoint && marker ? await captureWorkspace(ctx) : null;
    return { queue, marker, checkpoint, snapshot };
  });
}

export async function reviewWorkspaceChanges(
  ctx: RepoContext,
  ownerId: string,
  transport: typeof fetch = fetch,
  signal?: AbortSignal,
) {
  requireHostedIntegrations();
  if (ctx.db.name !== cloudDatabaseName(ownerId)) throw new Error("The workspace changed.");
  const state = await readState(ctx);
  if (!state.marker && state.queue.some(({ parked }) => !parked))
    throw new Error("Sync active changes before reviewing the remaining conflicts.");
  const previous = state.checkpoint ? checkpointSchema.parse(state.checkpoint) : null;
  const response = await transport(`/api/workspace?review=1&after=${previous?.revision ?? 0}`, {
    cache: "no-store",
    credentials: "same-origin",
    signal: signal ?? null,
    headers: { "x-panam-workspace-owner": ownerId },
  });
  if (!response.ok) throw new Error("Sign in and connect to review the cloud values.");
  const snapshot = responseSchema.parse(await response.json());
  if (snapshot.ownerId !== ownerId) throw new Error("The signed-in workspace changed.");
  const workspace = validateWorkspace(snapshot.workspace);
  if (
    (await sha256(new TextEncoder().encode(workspaceText(workspace)))) !== snapshot.digest &&
    (await sha256(new TextEncoder().encode(sortedStringify(workspace)))) !== snapshot.digest
  )
    throw new Error("The cloud snapshot checksum did not match.");
  const baseline = asRows(workspace);
  const tombstones = new Set(snapshot.tombstones.map(keyOf));
  const changedIds = new Set(snapshot.changedIds);
  const items = state.queue;
  const legacy = Boolean(state.snapshot);
  if (legacy && state.snapshot) {
    const local = asRows(state.snapshot);
    const differences = [...new Set([...baseline.keys(), ...local.keys()])].flatMap((key) => {
      const left = local.get(key);
      const right = baseline.get(key);
      return same(left, right) ? [] : [left ?? { ...right!, row: null }];
    });
    // An unenrolled B2.1 cache has no confirmed baseline. Preserve it as a single review.
    const command: QueuedCommand = { version: 1, id: newId(), changes: differences };
    return {
      state,
      baseline,
      checkpoint: snapshot.checkpoint,
      groups: [
        {
          ...analyzeGroup([{ key: "", command, parked: true }], baseline, tombstones, changedIds),
          requiresChoice: true,
          reason:
            "This copy has no confirmed baseline. Its local records can be archived before opening the cloud version.",
        },
      ],
      legacy,
    };
  }
  if (
    previous?.epoch !== snapshot.checkpoint.epoch ||
    previous.revision > snapshot.checkpoint.revision
  )
    throw new Error("The workspace generation changed. Your pending records were kept.");
  const groups = groupCommands(items).map((group) =>
    analyzeGroup(group, baseline, tombstones, changedIds),
  );
  return { state, baseline, checkpoint: snapshot.checkpoint, groups, legacy };
}

export type SyncReview = Awaited<ReturnType<typeof reviewWorkspaceChanges>>;
export type ReviewChoice = "cloud" | "reapply";

export async function applyWorkspaceReview(
  ctx: RepoContext,
  ownerId: string,
  review: SyncReview,
  choices: Record<string, ReviewChoice>,
  signal?: AbortSignal,
) {
  if (!isCloudDatabase(ctx.db) || ctx.db.name !== cloudDatabaseName(ownerId))
    throw new Error("The workspace changed.");
  const { db } = ctx;
  const rows = new Map(review.baseline);
  const outgoing: QueuedCommand[] = [];
  const parked: QueueItem[] = [];
  const archive: QueuedCommand[] = [];
  for (const group of review.groups) {
    const choice = choices[group.id];
    if (choice === "cloud") {
      archive.push(...group.items.map(({ command }) => command));
      continue;
    }
    if (!choice && group.requiresChoice) {
      parked.push(
        ...(group.staleDependency
          ? group.items.map((item) => ({
              ...item,
              command: { ...item.command, staleDependency: true },
            }))
          : group.items),
      );
      continue;
    }
    if (group.reason) throw new Error(group.reason);
    // Keep the exact old request, including its original ID and submitted base.
    archive.push(
      ...group.items
        .filter(
          ({ key, command }) =>
            key && [...command.changes, ...(command.before ?? [])].some((change) =>
              change.store === "settings" || change.store === "jobRuns" || involvesSharedLimit(change),
            ),
        )
        .map(({ command }) => command),
    );
    for (const command of group.rebased) {
      for (const change of command.changes) setRow(rows, change);
      outgoing.push({ ...command, id: newId() });
    }
  }
  if (review.legacy && parked.length)
    throw new Error("Choose the cloud version before continuing.");
  validateRows(rows);

  await db.transaction("rw", [...ALL_STORES], async () => {
    signal?.throwIfAborted();
    if (!same(await readState(ctx), review.state))
      throw new Error("Pending changes changed. Review the latest values before continuing.");
    const local = asRows(await captureWorkspace(ctx));
    let rebuild = false;
    for (const key of new Set([...local.keys(), ...rows.keys()])) {
      const before = local.get(key);
      const after = rows.get(key);
      if (same(before, after)) continue;
      const store = (after ?? before)!.store;
      rebuild ||= isEventProjectionSource(store);
      if (after?.store === "settings" && after.row)
        await putOwnerSettings(ctx, payloadSchema.shape.settings.parse(after.row));
      else if (after?.row) await db.table(after.store).put(after.row);
      else if (before) await db.table(before.store).delete(before.id);
    }
    if (rebuild) await rebuildEvents(ctx);
    await db.meta.bulkDelete(review.state.queue.map(({ key }) => key));
    await db.meta.delete(conflictKey);
    await db.meta.put({ key: checkpointKey, value: review.checkpoint });
    let order = Number((await db.meta.get(orderKey))?.value ?? 0);
    for (const item of parked) {
      const key = parkedPrefix + String(++order).padStart(16, "0");
      await db.meta.put({ key, value: item.command });
    }
    for (const command of outgoing) {
      const key = queuePrefix + String(++order).padStart(16, "0");
      await db.meta.put({ key, value: command });
    }
    if (archive.length) {
      await db.meta.put({
        key: archivePrefix + newId(),
        value: {
          at: Date.now(),
          commands: archive,
          ...(review.legacy ? { workspace: review.state.snapshot } : {}),
        },
      });
    }
    await db.meta.put({ key: orderKey, value: order });
    signal?.throwIfAborted();
  });
}

/** Only a rejected settings-only queue can rebase without a financial review. */
export async function tryRebaseOwnerSettings(
  ctx: RepoContext,
  ownerId: string,
  transport: typeof fetch,
  signal: AbortSignal,
) {
  const isSettingsOnly = ({ command, parked }: QueueItem) =>
    !parked && command.changes.every(({ store }) => store === "settings");
  const queue = await readQueue(ctx);
  if (!queue.length || !queue.every(isSettingsOnly)) return false;
  const review = await reviewWorkspaceChanges(ctx, ownerId, transport, signal);
  if (
    !review.state.queue.length ||
    !review.state.queue.every(isSettingsOnly) ||
    review.groups.some((group) => group.requiresChoice)
  )
    return false;
  await applyWorkspaceReview(ctx, ownerId, review, {}, signal);
  return true;
}
