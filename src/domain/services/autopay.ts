/**
 * Autopay selection — `05` §7.3, `09` §8.
 *
 * Pure plan builder; idempotency ("once per day") belongs to the scheduler in
 * Phase 10. The iOS processor itself has no internal guard, and that is
 * preserved here as an explicit boundary.
 */

import type { LocalDate } from "../dates";
import type {
  Investment,
  InvestmentOccurrence,
  RecurringOccurrence,
  RecurringPayment,
  UUID,
} from "../models/entities";

export type RecurringAutopayItem = {
  readonly payment: RecurringPayment;
  readonly occurrence: RecurringOccurrence;
  readonly amountMinor: number;
  readonly dueDate: LocalDate;
};

export type InvestmentAutopayItem = {
  readonly investment: Investment;
  readonly occurrence: InvestmentOccurrence;
  readonly amountMinor: number;
  readonly dueDate: LocalDate;
};

export type AutopayPlan = {
  readonly recurring: readonly RecurringAutopayItem[];
  readonly investments: readonly InvestmentAutopayItem[];
};

function paymentsById(payments: readonly RecurringPayment[]): ReadonlyMap<UUID, RecurringPayment> {
  return new Map(payments.map((payment) => [payment.id, payment]));
}

function investmentsById(investments: readonly Investment[]): ReadonlyMap<UUID, Investment> {
  return new Map(investments.map((investment) => [investment.id, investment]));
}

/** Due or overdue recurring occurrences whose template is autopay-enabled. */
export function selectRecurringAutopays(
  occurrences: readonly RecurringOccurrence[],
  payments: readonly RecurringPayment[],
  today: LocalDate,
): RecurringAutopayItem[] {
  const byId = paymentsById(payments);
  const items: RecurringAutopayItem[] = [];

  for (const occurrence of occurrences) {
    if (occurrence.isPaid || occurrence.isBounced) continue;
    if (occurrence.dueDate > today) continue;
    const payment = occurrence.parentId ? byId.get(occurrence.parentId) : undefined;
    if (!payment) continue;
    if (!payment.autopayEnabled || !payment.isActive || payment.isPaused) continue;
    items.push({
      payment,
      occurrence,
      amountMinor: occurrence.expectedAmountMinor,
      dueDate: occurrence.dueDate,
    });
  }

  return items.sort((left, right) =>
    left.dueDate === right.dueDate
      ? left.occurrence.id.localeCompare(right.occurrence.id)
      : left.dueDate < right.dueDate
        ? -1
        : 1,
  );
}

/** Due or overdue SIP contributions whose parent is autopay-enabled. */
export function selectInvestmentAutopays(
  occurrences: readonly InvestmentOccurrence[],
  investments: readonly Investment[],
  today: LocalDate,
): InvestmentAutopayItem[] {
  const byId = investmentsById(investments);
  const items: InvestmentAutopayItem[] = [];

  for (const occurrence of occurrences) {
    if (occurrence.isContributed || occurrence.isBounced || occurrence.isPaused) continue;
    if (occurrence.dueDate > today) continue;
    const investment = occurrence.parentId ? byId.get(occurrence.parentId) : undefined;
    if (!investment) continue;
    if (!investment.autopayEnabled || !investment.isActive || investment.isPaused) continue;
    items.push({
      investment,
      occurrence,
      amountMinor: occurrence.expectedAmountMinor,
      dueDate: occurrence.dueDate,
    });
  }

  return items.sort((left, right) =>
    left.dueDate === right.dueDate
      ? left.occurrence.id.localeCompare(right.occurrence.id)
      : left.dueDate < right.dueDate
        ? -1
        : 1,
  );
}

export function buildAutopayPlan(
  recurringOccurrences: readonly RecurringOccurrence[],
  payments: readonly RecurringPayment[],
  investmentOccurrences: readonly InvestmentOccurrence[],
  investments: readonly Investment[],
  today: LocalDate,
): AutopayPlan {
  return {
    recurring: selectRecurringAutopays(recurringOccurrences, payments, today),
    investments: selectInvestmentAutopays(investmentOccurrences, investments, today),
  };
}
