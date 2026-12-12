/** Existing settings + jobRuns, on-open only; no closed-tab/background. */
import { toLocalDate } from "@/domain/dates";
import { backupRepository } from "./backup";
import { jobRunsRepository } from "./job-runs";
import { settingsRepository } from "./settings";
import { isCloudDatabase } from "./sync-outbox";
import type { RepoContext } from "./run";
import { uploadDriveBackup, listGmailMessages, gmailQuery } from "@/integrations/google-api";
import { getValidGoogleToken, GoogleConnectionError } from "@/integrations/google";

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
function istHour(now: number): number {
  return new Date(now + IST_OFFSET_MS).getUTCHours();
}
export async function processOnOpenIntegrations(
  ctx: RepoContext,
  now = ctx.now(),
): Promise<{
  autoBackup: "skipped" | "ok" | "error" | "user-action";
  autoEmail: "skipped" | "ok" | "error" | "user-action";
}> {
  const settings = await settingsRepository(ctx).get();
  const today = toLocalDate(now);
  const jobs = jobRunsRepository(ctx);
  let autoBackup: "skipped" | "ok" | "error" | "user-action" = "skipped";
  let autoEmail: "skipped" | "ok" | "error" | "user-action" = "skipped";
  if (
    !isCloudDatabase(ctx.db) &&
    settings.autoBackupEnabled &&
    istHour(now) >= settings.autoBackupHour
  ) {
    const claimed = await jobs.claimOnce("autoBackup", today);
    if (claimed) {
      try {
        await getValidGoogleToken(ctx, now);
        const json = await backupRepository(ctx).exportJson("v2");
        await uploadDriveBackup(ctx, json, "v2");
        await jobs.succeed("autoBackup", today, now);
        autoBackup = "ok";
      } catch (error) {
        await jobs
          .fail("autoBackup", today, error instanceof Error ? error.message : "auto backup failed")
          .catch(() => {});
        autoBackup =
          error instanceof GoogleConnectionError &&
          (error.kind === "not-connected" ||
            error.kind === "reauthorization-required" ||
            error.kind === "expired" ||
            error.kind === "missing-configuration" ||
            error.kind === "permission")
            ? "user-action"
            : "error";
      }
    }
  }
  if (settings.autoEmailFetchEnabled && istHour(now) >= settings.autoEmailFetchHour) {
    const claimed = await jobs.claimOnce("autoEmailFetch", today);
    if (claimed) {
      try {
        await getValidGoogleToken(ctx, now);
        const terms = [
          ...settings.gmailSenderTerms.split(/\r?\n/),
          ...settings.gmailStatementSenderTerms.split(/\r?\n/),
        ].filter(Boolean);
        await listGmailMessages(
          ctx,
          gmailQuery({
            senderTerms: terms,
            newerThan: "30d",
            hasAttachment: true,
            statement: true,
          }),
        );
        await jobs.succeed("autoEmailFetch", today, now);
        autoEmail = "ok";
      } catch (error) {
        await jobs
          .fail(
            "autoEmailFetch",
            today,
            error instanceof Error ? error.message : "auto email fetch failed",
          )
          .catch(() => {});
        autoEmail =
          error instanceof GoogleConnectionError &&
          (error.kind === "not-connected" ||
            error.kind === "reauthorization-required" ||
            error.kind === "expired" ||
            error.kind === "missing-configuration" ||
            error.kind === "permission")
            ? "user-action"
            : "error";
      }
    }
  }
  return { autoBackup, autoEmail };
}
