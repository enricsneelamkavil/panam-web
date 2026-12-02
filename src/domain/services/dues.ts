/**
 * Upcoming dues, month-end commitments and the 12-month outlook —
 * `DashboardView.isOverdueOrDueSoon`, `DetailedDashboardView`
 * (`unpaidCommitmentsThroughMonthEnd`) and `FutureView`.
 *
 * D-09 (G-14) correction: unpaid loan installments are included in upcoming
 * dues, month-end commitments and the outlook. EMIs remain in commitments but
 * not the outlook (original-app scope, not a parity requirement); recorded in `docs/11-web-product-acceptance-checklist.md`.
 */

import { addDays, addMonths, addYears, startOfMonth, type LocalDate } from "../dates";
import type {
  CreditCardEMI,
  EMIInstallment,
  Investment,
  InvestmentOccurrence,
  Loan,
  LoanInstallment,
  RecurringOccurrence,
  RecurringPayment,
  UUID,
} from "../models/entities";
import { isReminderEligible } from "../models/enums";
import { isOverdueOrDueSoon } from "./recurring";

export type DueSource = "recurring" | "investment" | "emi" | "loan";

export type DueItem = {
  readonly source: DueSource;
  readonly sourceId: UUID;
  readonly parentId: UUID | undefined;
  readonly name: string;
  readonly dueDate: LocalDate;
  readonly amountMinor: number;
};

export type DuesInput = {
  readonly recurringOccurrences: readonly RecurringOccurrence[];
  readonly recurringPayments: readonly RecurringPayment[];
  readonly investmentOccurrences: readonly InvestmentOccurrence[];
  readonly investments: readonly Investment[];
  readonly emiInstallments: readonly EMIInstallment[];
  readonly emis: readonly CreditCardEMI[];
  readonly loanInstallments: readonly LoanInstallment[];
  readonly loans: readonly Loan[];
};

function indexById<T extends { id: UUID }>(items: readonly T[]): ReadonlyMap<UUID, T> {
  return new Map(items.map((item) => [item.id, item]));
}

function byDueDate(left: DueItem, right: DueItem): number {
  if (left.dueDate === right.dueDate) return left.sourceId.localeCompare(right.sourceId);
  return left.dueDate < right.dueDate ? -1 : 1;
}

/** Overdue or due within `windowDays`, including loans (D-09). */
export function upcomingDueItems(input: DuesInput, today: LocalDate, windowDays = 7): DueItem[] {
  const payments = indexById(input.recurringPayments);
  const loans = indexById(input.loans);
  const end = addDays(today, windowDays);
  const items: DueItem[] = [];

  for (const occurrence of input.recurringOccurrences) {
    const payment = occurrence.parentId ? payments.get(occurrence.parentId) : undefined;
    if (!isOverdueOrDueSoon(occurrence, payment, today, windowDays) || !payment) continue;
    items.push({
      source: "recurring",
      sourceId: occurrence.id,
      parentId: occurrence.parentId,
      name: payment.name,
      dueDate: occurrence.dueDate,
      amountMinor: occurrence.expectedAmountMinor,
    });
  }

  for (const installment of input.loanInstallments) {
    if (installment.isPaid || installment.dueDate > end) continue;
    const loan = installment.parentId ? loans.get(installment.parentId) : undefined;
    if (!loan || !loan.isActive) continue;
    items.push({
      source: "loan",
      sourceId: installment.id,
      parentId: installment.parentId,
      name: loan.name,
      dueDate: installment.dueDate,
      amountMinor: installment.amountMinor,
    });
  }

  return items.sort(byDueDate);
}

/** Unpaid recurring, SIP, EMI and (D-09) loan amounts before next month. */
export function unpaidCommitmentsThroughMonthEnd(input: DuesInput, today: LocalDate): number {
  const monthEnd = addMonths(startOfMonth(today), 1);
  const payments = indexById(input.recurringPayments);
  const investments = indexById(input.investments);
  const emis = indexById(input.emis);
  const loans = indexById(input.loans);
  let total = 0;

  for (const occurrence of input.recurringOccurrences) {
    if (occurrence.isPaid || occurrence.dueDate >= monthEnd) continue;
    const payment = occurrence.parentId ? payments.get(occurrence.parentId) : undefined;
    if (!payment || !payment.isActive || payment.isPaused) continue;
    total += occurrence.expectedAmountMinor;
  }

  for (const occurrence of input.investmentOccurrences) {
    if (
      occurrence.isContributed ||
      occurrence.isBounced ||
      occurrence.isPaused ||
      occurrence.dueDate >= monthEnd
    ) {
      continue;
    }
    const investment = occurrence.parentId ? investments.get(occurrence.parentId) : undefined;
    if (!investment || !investment.isActive || investment.isPaused) continue;
    total += occurrence.expectedAmountMinor;
  }

  for (const installment of input.emiInstallments) {
    if (installment.isPaid || installment.dueDate >= monthEnd) continue;
    const emi = installment.parentId ? emis.get(installment.parentId) : undefined;
    if (!emi || !emi.isActive) continue;
    total += installment.amountMinor;
  }

  for (const installment of input.loanInstallments) {
    if (installment.isPaid || installment.dueDate >= monthEnd) continue;
    const loan = installment.parentId ? loans.get(installment.parentId) : undefined;
    if (!loan || !loan.isActive) continue;
    total += installment.amountMinor;
  }

  return total;
}

/** Recurring + SIP + loan commitments within the next 12 months (D-09). */
export function outlook12Months(input: DuesInput, today: LocalDate): DueItem[] {
  const cutoff = addYears(today, 1);
  const payments = indexById(input.recurringPayments);
  const investments = indexById(input.investments);
  const loans = indexById(input.loans);
  const items: DueItem[] = [];

  for (const occurrence of input.recurringOccurrences) {
    if (occurrence.isPaid || occurrence.dueDate > cutoff) continue;
    const payment = occurrence.parentId ? payments.get(occurrence.parentId) : undefined;
    if (!payment || !payment.isActive || payment.isPaused) continue;
    if (!isReminderEligible(payment.cadence)) continue;
    items.push({
      source: "recurring",
      sourceId: occurrence.id,
      parentId: occurrence.parentId,
      name: payment.name,
      dueDate: occurrence.dueDate,
      amountMinor: occurrence.expectedAmountMinor,
    });
  }

  for (const occurrence of input.investmentOccurrences) {
    if (
      occurrence.isContributed ||
      occurrence.isBounced ||
      occurrence.isPaused ||
      occurrence.dueDate > cutoff
    ) {
      continue;
    }
    const investment = occurrence.parentId ? investments.get(occurrence.parentId) : undefined;
    if (!investment || !investment.isActive || investment.isPaused) continue;
    if (investment.cadence && !isReminderEligible(investment.cadence)) continue;
    items.push({
      source: "investment",
      sourceId: occurrence.id,
      parentId: occurrence.parentId,
      name: investment.name,
      dueDate: occurrence.dueDate,
      amountMinor: occurrence.expectedAmountMinor,
    });
  }

  for (const installment of input.loanInstallments) {
    if (installment.isPaid || installment.dueDate > cutoff) continue;
    const loan = installment.parentId ? loans.get(installment.parentId) : undefined;
    if (!loan || !loan.isActive) continue;
    items.push({
      source: "loan",
      sourceId: installment.id,
      parentId: installment.parentId,
      name: loan.name,
      dueDate: installment.dueDate,
      amountMinor: installment.amountMinor,
    });
  }

  return items.sort(byDueDate);
}

/** Convenience total for lists that only need the sum. */
export function totalDueMinor(items: readonly DueItem[]): number {
  return items.reduce((total, item) => total + item.amountMinor, 0);
}
