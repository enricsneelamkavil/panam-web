/** `jobRuns` compare-and-set claim; success recorded only after completion. */
import type { JobRun } from "@/domain/models/supporting";
import { write, type RepoContext } from "./run";
import { isCloudDatabase } from "./sync-outbox";

export type JobRunsRepository = {
  get(id: string): Promise<JobRun | null>;
  claimOnce(id: string, localDate: string): Promise<boolean>;
  succeed(id: string, localDate: string, at: number): Promise<void>;
  fail(id: string, localDate: string, message: string): Promise<void>;
};

export async function readDeviceJobRun({ db }: RepoContext, id: string) {
  const row = await db.jobRuns.get(id);
  // Old cloud-cache rows may have come from another browser. Keep them on disk
  // until this job runs locally, but never use them to claim or report execution.
  return row && (!isCloudDatabase(db) || row.deviceLocal === true) ? row : null;
}

export function jobRunsRepository(ctx: RepoContext): JobRunsRepository {
  return {
    get: (id) => readDeviceJobRun(ctx, id),
    async claimOnce(id, localDate) {
      return write(ctx, async () => {
        const existing = await readDeviceJobRun(ctx, id);
        if (existing?.lastRunLocalDate === localDate) return false;
        await ctx.db.jobRuns.put({
          ...(existing ?? {}),
          id,
          lastRunLocalDate: localDate,
          lastResult: existing?.lastResult ?? "skipped",
          deviceLocal: true,
        });
        return true;
      });
    },
    async succeed(id, localDate, at) {
      await write(ctx, async () => {
        await ctx.db.jobRuns.put({
          id,
          lastRunAt: at,
          lastRunLocalDate: localDate,
          lastResult: "ok",
          deviceLocal: true,
        });
      });
    },
    async fail(id, localDate, message) {
      await write(ctx, async () => {
        const existing = await readDeviceJobRun(ctx, id);
        await ctx.db.jobRuns.put({
          ...(existing ?? {}),
          id,
          lastRunLocalDate: "",
          lastResult: "error",
          error: message.slice(0, 300),
          deviceLocal: true,
        });
      });
    },
  };
}
