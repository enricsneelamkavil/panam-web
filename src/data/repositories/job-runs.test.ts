import { describe, expect, it } from "vitest";
import { withTestDatabase } from "../testing/harness";
import { createRepoContext } from "./run";
import { jobRunsRepository } from "./job-runs";
describe("jobRuns on-open", () => {
  it("CAS once, no silent success, retry after failure, last successful only", async () => {
    await withTestDatabase(async (db) => {
      const ctx = createRepoContext(db, { now: () => 1, deviceId: "t" });
      const jobs = jobRunsRepository(ctx);
      expect(await jobs.claimOnce("autoBackup", "2026-01-01")).toBe(true);
      expect(await jobs.claimOnce("autoBackup", "2026-01-01")).toBe(false);
      await jobs.fail("autoBackup", "2026-01-01", "x");
      expect((await jobs.get("autoBackup"))?.lastResult).toBe("error");
      expect((await jobs.get("autoBackup"))?.lastRunAt).toBeUndefined();
      expect(await jobs.claimOnce("autoBackup", "2026-01-01")).toBe(true);
      await jobs.succeed("autoBackup", "2026-01-01", 2);
      expect((await jobs.get("autoBackup"))?.lastResult).toBe("ok");
      expect((await jobs.get("autoBackup"))?.lastRunAt).toBe(2);
    });
  });
});
