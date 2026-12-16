/** Existing settings + jobRuns, on-open only; no closed-tab/background. */
import { hostedIntegrationsDisabled } from "@/lib/hosted-integrations";
import { toLocalDate } from "@/domain/dates";
import { jobRunsRepository } from "./job-runs";
import { settingsRepository } from "./settings";
import type { RepoContext } from "./run";
import { listGmailMessages, gmailQuery } from "@/integrations/google-api";
import { getValidGoogleToken, GoogleConnectionError } from "@/integrations/google";

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
function istHour(now: number): number {
  return new Date(now + IST_OFFSET_MS).getUTCHours();
}
/**
 * On-open integrations. Scheduled (auto) backup is intentionally NOT executed
 * here (CL10.3): autoBackupEnabled/autoBackupHour are dormant compatibility
 * fields and never trigger Drive upload. Only the auto email fetch on-open job
 * runs; no closed-tab, background, or service-worker scheduling exists.
 */
export async function processOnOpenIntegrations(
  ctx: RepoContext,
  now = ctx.now(),
): Promise<{
  autoEmail: "skipped" | "ok" | "error" | "user-action";
}> {
  if (hostedIntegrationsDisabled) return { autoEmail: "skipped" };
  const settings = await settingsRepository(ctx).get();
  const today = toLocalDate(now);
  const jobs = jobRunsRepository(ctx);
  let autoEmail: "skipped" | "ok" | "error" | "user-action" = "skipped";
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
  return { autoEmail };
}
