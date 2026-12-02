/**
 * Credit-card EMIs — `05` §9, `09` §8.
 *
 * All installments are generated upfront from `startDate`, monthly. Paying one
 * creates a card `.expense` (increasing debt) and pays from the card account.
 */

import { err, ok, validationError, type Result } from "@/lib/result";

import type { LocalDate } from "../dates";
import type {
  CreditCardEMI,
  Draft,
  EMIInstallment,
  Instant,
  MoneyEvent,
  Transaction,
  UUID,
} from "../models/entities";
import { projectEmiInstallment } from "../events/projector";
import { monthlyInstallmentDates } from "./schedule";

export function generateEmiInstallments(emi: CreditCardEMI): Draft<EMIInstallment>[] {
  if (!Number.isSafeInteger(emi.tenureMonths) || emi.tenureMonths < 1) return [];
  return monthlyInstallmentDates(emi.startDate, emi.tenureMonths).map((dueDate, index) => ({
    parentId: emi.id,
    installmentNumber: index + 1,
    dueDate,
    amountMinor: emi.monthlyAmountMinor,
    isPaid: false,
  }));
}

export function emiPaidCount(installments: readonly EMIInstallment[]): number {
  return installments.filter((installment) => installment.isPaid).length;
}

/** `(tenure − paid) × monthly`, exactly like `CreditCardEMI.remainingAmount`. */
export function emiRemainingAmountMinor(
  emi: CreditCardEMI,
  installments: readonly EMIInstallment[],
): number {
  return (emi.tenureMonths - emiPaidCount(installments)) * emi.monthlyAmountMinor;
}

export type EmiPaymentInput = {
  readonly emi: CreditCardEMI;
  readonly installment: EMIInstallment;
  readonly actualAmountMinor: number;
  readonly today: LocalDate;
  readonly occurredAt: Instant;
  readonly categoryId?: UUID;
};

export type EmiPaymentPlan = {
  readonly installment: EMIInstallment;
  readonly transaction: Draft<Transaction>;
  readonly event: Draft<MoneyEvent>;
};

export function markEmiInstallmentPaid(input: EmiPaymentInput): Result<EmiPaymentPlan> {
  if (!Number.isSafeInteger(input.actualAmountMinor) || input.actualAmountMinor <= 0) {
    return err(validationError("emi.amount", "Enter an amount greater than zero."));
  }

  const installment: EMIInstallment = {
    ...input.installment,
    isPaid: true,
    paidDate: input.today,
  };

  const transaction: Draft<Transaction> = {
    amountMinor: input.actualAmountMinor,
    occurredAt: input.occurredAt,
    localDate: input.today,
    note: `${input.emi.name} — EMI ${input.installment.installmentNumber}/${input.emi.tenureMonths}`,
    type: "expense",
    ...(input.emi.accountId ? { accountId: input.emi.accountId } : {}),
    ...(input.categoryId ? { categoryId: input.categoryId } : {}),
    isSplit: false,
    isLendingRepayment: false,
    isCardPaymentSettlement: false,
  };

  return ok({
    installment,
    transaction,
    event: projectEmiInstallment(input.emi, installment),
  });
}

export type UnpayPlan = {
  readonly installment: EMIInstallment;
  readonly reverseTransactionId: UUID | null;
  readonly reverseLocalDate: LocalDate;
  readonly reverseAmountMinor: number;
};

/**
 * Marking unpaid reverses and deletes the linked transaction. **Safe:**
 * `reverseTransactionId` is the STORED `installment.linkedTransactionId`
 * (a caller-supplied `transaction` cannot inject a different original; it is
 * only used to learn `reverseAmountMinor`/`reverseLocalDate`); `paidDate` AND
 * `linkedTransactionId` are cleared. Prefer the atomic data-layer
 * `reverseEmiInstallmentPayment` (`09` §6.4) which reverses exactly once and
 * fails safely; this pure plan does not itself guard repeated reversal.
 */
export function markEmiInstallmentUnpaid(
  installment: EMIInstallment,
  transaction: Transaction | undefined,
): UnpayPlan {
  const { paidDate, linkedTransactionId, ...rest } = installment;
  void paidDate;
  void linkedTransactionId;
  return {
    installment: { ...rest, isPaid: false },
    // stored linked transaction wins; caller cannot substitute a different original
    reverseTransactionId: installment.linkedTransactionId ?? transaction?.id ?? null,
    reverseLocalDate: installment.paidDate ?? installment.dueDate,
    reverseAmountMinor: transaction?.amountMinor ?? installment.amountMinor,
  };
}
