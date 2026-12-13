/**
 * Investments — `05` §8, `09` §8.
 *
 * Invested value is contribution history only; `currentValue` comes solely from
 * a confirmed demat valuation. No XIRR or time-weighted return is invented.
 */

import { err, ok, validationError, type Result } from "@/lib/result";

import { addMonths, startOfLocalDayInstant, type LocalDate } from "../dates";
import { valuationSnapshot } from "./investment-valuation";
import { acquisitionCostMinor } from "./investment-lots";
import type {
  Draft,
  Instant,
  Investment,
  InvestmentOccurrence,
  MoneyEvent,
  Transaction,
  UUID,
} from "../models/entities";
import { projectInvestmentOccurrence } from "../events/projector";
import { occurrenceDates } from "./schedule";

export function totalContributedMinor(occurrences: readonly InvestmentOccurrence[]): number {
  return occurrences
    .filter((occurrence) => occurrence.isContributed)
    .reduce(
      (total, occurrence) =>
        total + (occurrence.actualAmountMinor ?? occurrence.expectedAmountMinor),
      0,
    );
}

/** Legacy contributions plus each newly funded purchase exactly once. */
export function investedValueMinor(
  investment: Investment,
  occurrences: readonly InvestmentOccurrence[],
): number {
  let invested = investment.isRecurring
    ? investment.priorAmountMinor + totalContributedMinor(occurrences)
    : investment.amountMinor;
  for (const lot of investment.acquisition?.lots ?? []) {
    if (lot.purchase?.kind !== "funded") continue;
    const cost = acquisitionCostMinor(lot);
    if (cost.ok && cost.value !== undefined) invested += cost.value;
  }
  return invested;
}

export type InvestmentReturns = {
  readonly investedMinor: number;
  readonly currentValueMinor: number;
  readonly absoluteReturnMinor: number;
  readonly percent: number | null;
};

/**
 * Returns are shown only once an eligible valuation exists. The current value
 * comes from the same chronological contract as every other valuation reader
 * (`valuationSnapshot`): a future-dated entry becomes the effective value only
 * on its date, so returns can never disagree with the displayed current value.
 */
export function investmentReturns(
  investment: Investment,
  occurrences: readonly InvestmentOccurrence[],
  today: LocalDate,
): InvestmentReturns | null {
  const current = valuationSnapshot(investment, today).currentValueMinor;
  if (current === undefined) return null;
  const investedMinor = investedValueMinor(investment, occurrences);
  const absoluteReturnMinor = current - investedMinor;
  return {
    investedMinor,
    currentValueMinor: current,
    absoluteReturnMinor,
    percent: investedMinor === 0 ? null : (absoluteReturnMinor / investedMinor) * 100,
  };
}

export type InvestmentGenerationInput = {
  readonly investment: Investment;
  readonly today: LocalDate;
  readonly existingDueDates?: readonly LocalDate[];
  readonly monthsAhead?: number;
};

export function generateInvestmentOccurrences(
  input: InvestmentGenerationInput,
): Draft<InvestmentOccurrence>[] {
  const { investment, today, existingDueDates = [], monthsAhead = 12 } = input;
  if (!investment.isRecurring || !investment.isActive || investment.isPaused) return [];
  if (!investment.cadence) return [];

  const horizon = addMonths(today, monthsAhead);
  return occurrenceDates(investment.date, investment.cadence, horizon, existingDueDates).map(
    (dueDate) => ({
      parentId: investment.id,
      dueDate,
      expectedAmountMinor: investment.amountMinor,
      isContributed: false,
      isBounced: false,
      isPaused: false,
    }),
  );
}

export type ContributeInput = {
  readonly investment: Investment;
  readonly occurrence: InvestmentOccurrence;
  readonly actualAmountMinor: number;
  readonly today: LocalDate;
  readonly occurredAt: Instant;
  readonly categoryId?: UUID;
  readonly contributedOn?: LocalDate;
};

export type ContributePlan = {
  readonly occurrence: InvestmentOccurrence;
  readonly transaction: Draft<Transaction>;
  readonly event: Draft<MoneyEvent>;
};

/** Mirrors `InvestmentOccurrence.markContributed`. */
export function markOccurrenceContributed(input: ContributeInput): Result<ContributePlan> {
  if (!Number.isSafeInteger(input.actualAmountMinor) || input.actualAmountMinor <= 0) {
    return err(validationError("investment.amount", "Enter an amount greater than zero."));
  }

  const localDate =
    input.contributedOn ??
    (input.investment.cadence === "daily" ? input.occurrence.dueDate : input.today);
  const occurredAt =
    localDate === input.today ? input.occurredAt : startOfLocalDayInstant(localDate);

  const occurrence: InvestmentOccurrence = {
    ...input.occurrence,
    isContributed: true,
    contributedDate: localDate,
    actualAmountMinor: input.actualAmountMinor,
  };

  const transaction: Draft<Transaction> = {
    amountMinor: input.actualAmountMinor,
    occurredAt,
    localDate,
    note: input.investment.name,
    type: "expense",
    ...(input.investment.accountId ? { accountId: input.investment.accountId } : {}),
    ...(input.categoryId ? { categoryId: input.categoryId } : {}),
    isSplit: false,
    isLendingRepayment: false,
    isCardPaymentSettlement: false,
  };

  return ok({
    occurrence,
    transaction,
    event: projectInvestmentOccurrence(input.investment, occurrence),
  });
}

export type SetPausedPlan = {
  readonly investment: Investment;
  readonly removeIds: readonly UUID[];
  readonly add: readonly Draft<InvestmentOccurrence>[];
};

/** Pausing removes future uncontributed rows; resuming regenerates them. */
export function setInvestmentPaused(
  investment: Investment,
  occurrences: readonly InvestmentOccurrence[],
  today: LocalDate,
  paused: boolean,
): SetPausedPlan {
  if (paused) {
    return {
      investment: { ...investment, isPaused: true, pausedDate: today },
      removeIds: occurrences
        .filter((occurrence) => !occurrence.isContributed && occurrence.dueDate > today)
        .map((occurrence) => occurrence.id),
      add: [],
    };
  }

  const { pausedDate, ...rest } = investment;
  void pausedDate;
  const resumed: Investment = { ...rest, isPaused: false };
  return {
    investment: resumed,
    removeIds: [],
    add: generateInvestmentOccurrences({
      investment: resumed,
      today,
      existingDueDates: occurrences.map((occurrence) => occurrence.dueDate),
    }),
  };
}
