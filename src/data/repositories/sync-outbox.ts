import Dexie from "dexie";

import { changeSchema, syncStores, type Change, type Checkpoint } from "../cloud/sync";
import { sortedStringify } from "../backup/json";
import { ALL_STORES, type PanamDatabase } from "../db/schema";

import { trackedWrites, type TrackedWrites } from "../db/track-writes";
import { newId } from "@/lib/ids";
import type { Settings } from "@/domain/models/supporting";
import { portableSettings } from "../settings-boundary";
import { payloadSchema } from "../backup/v2";

export const initialDigestKey = "cloud.initialWorkspaceDigest";
export const checkpointKey = "cloud.sync.checkpoint";
export const conflictKey = "cloud.sync.conflict";
export const queuePrefix = "cloud.sync.command.";
export const parkedPrefix = "cloud.sync.parked.";
export const archivePrefix = "cloud.sync.archive.";
export const orderKey = "cloud.sync.order";

export { cloudDatabaseName, isCloudDatabase } from "../db/track-writes";

export type QueuedCommand = {
  version: 1;
  id: string;
  changes: Change[];
  before?: Change[];
  staleDependency?: boolean;
  statementApprovalRejected?: true;
  base?: Checkpoint;
};

/** A persisted base means the request may already have reached the server. */
export function projectUnsubmittedCommand(command: QueuedCommand) {
  const changes: Change[] = [];
  const before: Change[] = [];
  for (const change of command.changes) {
    if (change.store === "jobRuns") continue;
    const previous = command.before?.find(
      ({ store, id }) => store === change.store && id === change.id,
    );
    if (change.store !== "settings") {
      changes.push(change);
      if (previous) before.push(previous);
      continue;
    }
    const settings = payloadSchema.shape.settings.safeParse(change.row);
    const baseline = payloadSchema.shape.settings.safeParse(previous?.row);
    if (!settings.success || !baseline.success || change.id !== "app") return null;
    const row = portableSettings(settings.data);
    const prior = portableSettings(baseline.data);
    if (sortedStringify(row) !== sortedStringify(prior)) {
      changes.push({ ...change, row });
      before.push({ ...change, row: prior });
    }
  }
  return { ...command, changes, ...(command.before && { before }) };
}

export async function recordCloudWrite<T>(
  db: PanamDatabase,
  work: () => Promise<T> | T,
): Promise<T> {
  return db.transaction("rw", [...ALL_STORES], async () => {
    const native = Dexie.currentTransaction!.idbtrans;
    // Nested repositories share the same native transaction and command.
    if (trackedWrites.has(native) || !(await db.meta.get(initialDigestKey))) return work();

    const touches: TrackedWrites = new Map(syncStores.map((store) => [store, new Map()]));
    trackedWrites.set(native, touches);
    const result = await work();
    const changes: Change[] = [];
    const preimages: Change[] = [];
    for (const store of syncStores) {
      const touched = touches.get(store)!;
      if (!touched.size) continue;
      const ids = [...touched.keys()];
      const rows = await db.table<Record<string, unknown>, string>(store).bulkGet(ids);
      for (const [index, id] of ids.entries()) {
        const project = (value: Record<string, unknown> | undefined): Record<string, unknown> | undefined =>
          store === "settings" && value ? portableSettings(value as unknown as Settings) : value;
        const before = project(touched.get(id));
        const row = project(rows[index]);
        if (sortedStringify(before ?? null) === sortedStringify(row ?? null)) continue;
        preimages.push(
          changeSchema.parse({
            store,
            id,
            row: before ? JSON.parse(JSON.stringify(before)) : null,
          }),
        );
        const membership =
          store === "accounts" && row &&
          before?.creditLimitGroupId !== row.creditLimitGroupId
            ? {
                fromGroupId: before?.creditLimitGroupId ?? null,
                ...(row.creditLimitGroupId === undefined && {
                  independentLimitMinor: row.creditLimitMinor ?? null,
                }),
              }
            : undefined;
        changes.push(changeSchema.parse({
          store, id, row: row ? JSON.parse(JSON.stringify(row)) : null,
          ...(membership && { creditLimitMembership: membership }),
        }));
      }
    }
    if (changes.length) {
      const order = Number((await db.meta.get(orderKey))?.value ?? 0) + 1;
      const command: QueuedCommand = { version: 1, id: newId(), changes, before: preimages };
      await db.meta.bulkPut([
        { key: orderKey, value: order },
        { key: queuePrefix + String(order).padStart(16, "0"), value: command },
      ]);
    }
    return result;
  });
}
