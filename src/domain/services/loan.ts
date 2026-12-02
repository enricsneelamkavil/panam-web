/**
 * Loans — `05` §9, `09` §8.
 *
 * Upfront monthly schedule; `interestRate` is informational and never
 * amortized. D-09 additionally includes unpaid loan installments in dues and
 * the 12-month outlook.
 */

import { err, ok, validationError, type Result } from "@/lib/result";

import { startOfLocalDayInstant, type LocalDate } from "../dates";
import type {
  Draft,
  Instant,
  Loan,
  LoanInstallment,
  MoneyEvent,
  Transaction,
  UUID,
} from "../models/entities";
import { projectLoanInstallment } from "../events/projector";
import { monthlyInstallmentDates } from "./schedule";

export function generateLoanInstallments(loan: Loan): Draft<LoanInstallment>[] {
  if (!Number.isSafeInteger(loan.tenureMonths) || loan.tenureMonths < 1) return [];
  return monthlyInstallmentDates(loan.startDate, loan.tenureMonths).map((dueDate, index) => ({
    parentId: loan.id,
    installmentNumber: index + 1,
    dueDate,
    amountMinor: loan.emiAmountMinor,
    isPaid: false,
  }));
}

export function loanPaidCount(installments: readonly LoanInstallment[]): number {
  return installments.filter((installment) => installment.isPaid).length;
}

/** `(tenure − paid) × EMI`, the iOS `remainingAmount` rule. */
export function loanRemainingAmountMinor(
  loan: Loan,
  installments: readonly LoanInstallment[],
): number {
  return (loan.tenureMonths - loanPaidCount(installments)) * loan.emiAmountMinor;
}

export type LoanPaymentInput = {
  readonly loan: Loan;
  readonly installment: LoanInstallment;
  readonly actualAmountMinor: number;
  readonly today: LocalDate;
  readonly occurredAt: Instant;
  readonly categoryId?: UUID;
};

export type LoanPaymentPlan = {
  readonly installment: LoanInstallment;
  readonly transaction: Draft<Transaction>;
  readonly event: Draft<MoneyEvent>;
};

export function markLoanInstallmentPaid(input: LoanPaymentInput): Result<LoanPaymentPlan> {
  if (!Number.isSafeInteger(input.actualAmountMinor) || input.actualAmountMinor <= 0) {
    return err(validationError("loan.amount", "Enter an amount greater than zero."));
  }

  const installment: LoanInstallment = {
    ...input.installment,
    isPaid: true,
    paidDate: input.today,
  };

  const transaction: Draft<Transaction> = {
    amountMinor: input.actualAmountMinor,
    occurredAt: input.occurredAt,
    localDate: input.today,
    note: `${input.loan.name} — EMI ${input.installment.installmentNumber}/${input.loan.tenureMonths}`,
    type: "expense",
    ...(input.loan.accountId ? { accountId: input.loan.accountId } : {}),
    ...(input.categoryId ? { categoryId: input.categoryId } : {}),
    isSplit: false,
    isLendingRepayment: false,
    isCardPaymentSettlement: false,
  };

  return ok({
    installment,
    transaction,
    event: projectLoanInstallment(input.loan, installment),
  });
}

export type LoanUnpayPlan = {
  readonly installment: LoanInstallment;
  readonly reverseTransactionId: UUID | null;
  readonly reverseLocalDate: LocalDate;
  readonly reverseAmountMinor: number;
};

/**
 * Safe unpaid plan: `reverseTransactionId` is the STORED
 * `installment.linkedTransactionId` (a caller-supplied `transaction` cannot
 * inject a different original; only used for amount/date); `paidDate` AND
 * `linkedTransactionId` are cleared. Prefer atomic `reverseLoanInstallmentPayment`
 * (`09` §6.4); this pure plan does not itself guard repeated reversal.
 */
export function markLoanInstallmentUnpaid(
  installment: LoanInstallment,
  transaction: Transaction | undefined,
): LoanUnpayPlan {
  const { paidDate, linkedTransactionId, ...rest } = installment;
  void paidDate;
  void linkedTransactionId;
  return {
    installment: { ...rest, isPaid: false },
    reverseTransactionId: installment.linkedTransactionId ?? transaction?.id ?? null,
    reverseLocalDate: installment.paidDate ?? installment.dueDate,
    reverseAmountMinor: transaction?.amountMinor ?? installment.amountMinor,
  };
}

/** First unpaid installment, used by dues/outlook without inventing a window. */
export function firstUnpaidInstallment(
  installments: readonly LoanInstallment[],
): LoanInstallment | undefined {
  return installments
    .filter((installment) => !installment.isPaid)
    .sort((left, right) => left.installmentNumber - right.installmentNumber)[0];
}

/** Local-date instant helper re-exported for callers building drafts. */
export function installmentInstant(date: LocalDate): Instant {
  return startOfLocalDayInstant(date);
}
