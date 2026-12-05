import { z } from "zod";
import { workspaceTables } from "./workspace-tables";

export const supportTables = {
  importBatches: "import_batches",
  importCandidates: "import_candidates",
  jobRuns: "job_runs",
  syncLog: "legacy_sync_log",
} as const;

export const syncTables = { ...workspaceTables, ...supportTables, settings: "settings" } as const;
export type SyncStore = keyof typeof syncTables;
export const syncStores = Object.keys(syncTables) as SyncStore[];
export const revisionSchema = z.number().int().nonnegative();
export const changeSchema = z.strictObject({
  store: z.enum(syncStores),
  id: z.string().min(1),
  row: z.record(z.string(), z.json()).nullable(),
});
export type Change = z.infer<typeof changeSchema>;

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
  changes: z.array(changeSchema).min(1),
});
export const pullSchema = z.strictObject({
  epoch: z.uuid(),
  commits: z.array(commitSchema),
  more: z.boolean(),
});
