/** FP-6 on-open autopay scheduler. No closed-tab/service-worker cron/background sync. */
import { buildAutopayPlan } from "@/domain/services/autopay";
import { toLocalDate } from "@/domain/dates";
import type { JobRun } from "@/domain/models/supporting";

import { recordInvestmentContribution, recordRecurringPayment } from "./linked-payments";
import { readDeviceJobRun } from "./job-runs";
import type { RepoContext } from "./run";
import { write } from "./run";
import { settingsRepository } from "./settings";

const JOB_ID = "autopay";
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

export async function processOnOpenAutopay(
  ctx: RepoContext,
  now = ctx.now(),
): Promise<{ recurring: number; investments: number; skipped: boolean }> {
  const db = ctx.db;
  const settings = await settingsRepository(ctx).get();
  const today = toLocalDate(now);
  // Asia/Kolkata local hour
  const hour = new Date(now + IST_OFFSET_MS).getUTCHours();
  if (hour < (settings.autopayHour ?? 6)) return { recurring: 0, investments: 0, skipped: true };

  // CAS once/day claim inside one transaction
  const claimed = await write(ctx, async () => {
    const existing = await readDeviceJobRun(ctx, JOB_ID);
    if (existing?.lastRunLocalDate === today) return false;
    const next: JobRun = {
      id: JOB_ID,
      lastRunAt: now,
      lastRunLocalDate: today,
      lastResult: "ok",
      deviceLocal: true,
    };
    await db.jobRuns.put(next);
    return true;
  });
  if (!claimed) return { recurring: 0, investments: 0, skipped: true };

  const [recurringOccurrences, recurringPayments, investmentOccurrences, investments] =
    await Promise.all([
      db.recurringOccurrences.toArray(),
      db.recurringPayments.toArray(),
      db.investmentOccurrences.toArray(),
      db.investments.toArray(),
    ]);
  const plan = buildAutopayPlan(
    recurringOccurrences,
    recurringPayments,
    investmentOccurrences,
    investments,
    today,
  );

  let recurring = 0;
  let investmentsCount = 0;
  for (const item of plan.recurring) {
    const result = await recordRecurringPayment(ctx, {
      occurrenceId: item.occurrence.id,
      payment: item.payment,
      actualAmountMinor: item.amountMinor,
      today,
      occurredAt: now,
      paidOn: item.dueDate,
    });
    if (
      result.ok &&
      (result.value.status === "recorded" || result.value.status === "no-transaction")
    )
      recurring += 1;
  }
  for (const item of plan.investments) {
    const result = await recordInvestmentContribution(ctx, {
      occurrenceId: item.occurrence.id,
      investment: item.investment,
      actualAmountMinor: item.amountMinor,
      today,
      occurredAt: now,
      contributedOn: item.dueDate,
    });
    if (
      result.ok &&
      (result.value.status === "recorded" || result.value.status === "no-transaction")
    )
      investmentsCount += 1;
  }
  return { recurring, investments: investmentsCount, skipped: false };
}
