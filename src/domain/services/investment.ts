/**
 * Investments — `05` §8, `09` §8.
 *
 * Invested value is contribution history only; `currentValue` comes solely from
 * a confirmed demat valuation. No XIRR or time-weighted return is invented.
 */

import { err, ok, validationError, type Result } from "@/lib/result";

import { addMonths, startOfLocalDayInstant, type LocalDate } from "../dates";
import { investmentPosition } from "./investment-disposals";
import { currentValuation, valuationSnapshot } from "./investment-valuation";
import { acquisitionCostMinor } from "./investment-lots";
import type {
  Draft,
  Instant,
  Investment,
  InvestmentOccurrence,
  MoneyEvent,
  Paise,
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
    const cost = acquisitionCostMinor(lot);
    if (!cost.ok || cost.value === undefined || cost.value <= 0) continue;
    // A funded purchase lot counts toward invested. A dividend-reinvestment lot
    // (historical purchase kind, reinvestmentFrom set) counts exactly once: its
    // cost came from a distribution that was never posted as cash income.
    const isReinvestment = lot.reinvestmentFrom !== undefined;
    if (lot.purchase?.kind !== "funded" && !isReinvestment) continue;
    invested += cost.value;
  }
  return invested;
}

export type InvestmentReturns = {
  readonly investedMinor: number;
  readonly currentValueMinor: number;
  readonly absoluteReturnMinor: number;
  readonly percent: number | null;
};

function remainingValuation(
  investment: Investment,
  today: LocalDate,
  position: Extract<ReturnType<typeof investmentPosition>, { ok: true }>["value"],
): Paise | undefined {
  const valuation = currentValuation(investment, today);
  if (
    !valuation ||
    (position.latestDisposalDate && valuation.valuationDate <= position.latestDisposalDate) ||
    (position.latestTransferDate && valuation.valuationDate <= position.latestTransferDate) ||
    (position.latestAcquisitionDate && valuation.valuationDate <= position.latestAcquisitionDate) ||
    (position.quantity === "0" && valuation.marketValueMinor !== 0)
  )
    return undefined;
  return valuation.marketValueMinor;
}

export function hasEligibleUnitMovements(investment: Investment, today: LocalDate): boolean {
  return Boolean(
    investment.disposals?.some(({ disposedOn }) => disposedOn <= today) ||
    investment.transfers?.some(({ transferredOn }) => transferredOn <= today)
  );
}

/** Market value uses MD15 chronology. A sale or transfer makes an earlier snapshot historical. */
export function investmentMarketValue(investment: Investment, today: LocalDate): Paise | undefined {
  if (!hasEligibleUnitMovements(investment, today))
    return valuationSnapshot(investment, today).currentValueMinor;
  const position = investmentPosition(investment, today);
  return position.ok ? remainingValuation(investment, today, position.value) : undefined;
}

/** Legacy holdings use contribution history. Sales and transfers use remaining FIFO basis. */
export function investmentReturns(
  investment: Investment,
  occurrences: readonly InvestmentOccurrence[],
  today: LocalDate,
): InvestmentReturns | null {
  let current: Paise | undefined;
  let investedMinor: Paise;
  if (hasEligibleUnitMovements(investment, today)) {
    const position = investmentPosition(investment, today);
    if (!position.ok || position.value.remainingCostMinor === undefined) return null;
    investedMinor = position.value.remainingCostMinor;
    current = remainingValuation(investment, today, position.value);
  } else {
    current = valuationSnapshot(investment, today).currentValueMinor;
    investedMinor = investedValueMinor(investment, occurrences);
  }
  if (current === undefined) return null;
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
