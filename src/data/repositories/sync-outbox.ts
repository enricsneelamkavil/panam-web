import Dexie from "dexie";

import { changeSchema, syncStores, type Change, type Checkpoint } from "../cloud/sync";
import { sortedStringify } from "../backup/json";
import { ALL_STORES, type PanamDatabase } from "../db/schema";

import { trackedWrites, type TrackedWrites } from "../db/track-writes";
import { newId } from "@/lib/ids";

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
  base?: Checkpoint;
};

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
        const before = touched.get(id);
        const row = rows[index];
        if (sortedStringify(before ?? null) === sortedStringify(row ?? null)) continue;
        preimages.push(
          changeSchema.parse({
            store,
            id,
            row: before ? JSON.parse(JSON.stringify(before)) : null,
          }),
        );
        changes.push(
          changeSchema.parse({ store, id, row: row ? JSON.parse(JSON.stringify(row)) : null }),
        );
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
