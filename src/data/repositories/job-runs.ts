/** `jobRuns` compare-and-set claim; success recorded only after completion. */
import type { JobRun } from "@/domain/models/supporting";
import { write, type RepoContext } from "./run";

export type JobRunsRepository = {
  get(id: string): Promise<JobRun | null>;
  claimOnce(id: string, localDate: string): Promise<boolean>;
  succeed(id: string, localDate: string, at: number): Promise<void>;
  fail(id: string, localDate: string, message: string): Promise<void>;
};
export function jobRunsRepository(ctx: RepoContext): JobRunsRepository {
  return {
    async get(id) {
      return (await ctx.db.jobRuns.get(id)) ?? null;
    },
    async claimOnce(id, localDate) {
      return write(ctx, async () => {
        const existing = await ctx.db.jobRuns.get(id);
        if (existing?.lastRunLocalDate === localDate) return false;
        await ctx.db.jobRuns.put({
          ...(existing ?? {}),
          id,
          lastRunLocalDate: localDate,
          lastResult: existing?.lastResult ?? "skipped",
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
        });
      });
    },
    async fail(id, localDate, message) {
      await write(ctx, async () => {
        const existing = await ctx.db.jobRuns.get(id);
        await ctx.db.jobRuns.put({
          ...(existing ?? {}),
          id,
          lastRunLocalDate: "",
          lastResult: "error",
          error: message.slice(0, 300),
        });
      });
    },
  };
}
