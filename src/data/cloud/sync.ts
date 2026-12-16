import { z } from "zod";
import { workspaceTables } from "./workspace-tables";

export const supportTables = {
  importBatches: "import_batches",
  importCandidates: "import_candidates",
  syncLog: "legacy_sync_log",
} as const;

export const syncTables = { ...workspaceTables, ...supportTables, settings: "settings" } as const;
export const syncStores = Object.keys(syncTables) as (keyof typeof syncTables)[];
export const revisionSchema = z.number().int().nonnegative();
export const changeSchema = z.strictObject({
  store: z.enum([...syncStores, "jobRuns"]),
  id: z.string().min(1),
  row: z.record(z.string(), z.json()).nullable(),
  /** Required for a membership transition on an existing card. Request metadata only. */
  creditLimitMembership: z.strictObject({
    fromGroupId: z.string().min(1).nullable(),
    independentLimitMinor: z.number().int().nonnegative().nullable().optional(),
  }).optional(),
});
export type Change = z.infer<typeof changeSchema>;
export type SyncStore = Change["store"];

export const checkpointSchema = z.strictObject({ epoch: z.uuid(), revision: revisionSchema });
export type Checkpoint = z.infer<typeof checkpointSchema>;
export const commandSchema = z.strictObject({
  version: z.literal(1),
  id: z.uuid(),
  base: checkpointSchema,
  changes: z.array(changeSchema).min(1),
});
export const commitSchema = z.strictObject({
  revision: revisionSchema,
  // A legacy revision containing only device jobs still advances the cursor.
  changes: z.array(changeSchema),
});
export const pullSchema = z.strictObject({
  epoch: z.uuid(),
  commits: z.array(commitSchema),
  more: z.boolean(),
});
