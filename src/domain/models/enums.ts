/**
 * Domain vocabulary — ported from `Panam/Models/Transaction.swift`,
 * `LendingEntry.swift`, `RecurringPayment.swift`, and the enums in `09` §5.1.
 *
 * These are pure predicates and mappings: no storage, no framework, no IO.
 */

import type { Transaction } from "./entities";

export type {
  AccountType,
  Cadence,
  CardNetwork,
  CardPaymentType,
  EventType,
  InstrumentType,
  LendingKind,
  PaymentMethod,
  TransactionType,
} from "./entities";

import type { Cadence, CardPaymentType, EventType, LendingKind, TransactionType } from "./entities";

/** Types that move an account balance in the income direction. */
export function isIncomeLike(type: TransactionType): boolean {
  return type === "income" || type === "interest" || type === "dividend" || type === "refund";
}

/** Types that count directly towards expense totals, before refund netting. */
export function isExpenseLike(type: TransactionType): boolean {
  return type === "expense" || type === "taxAndFee";
}

export function isTransferLike(type: TransactionType): boolean {
  return type === "selfTransfer" || type === "cashWithdrawal";
}

/** Transfers and adjustments never enter income/expense totals. */
export function isExcludedType(type: TransactionType): boolean {
  return isTransferLike(type) || type === "adjustment";
}

/** Type-level exclusions plus lending settlements and card-payment settlements. */
export function isExcludedFromFlow(transaction: Transaction): boolean {
  return (
    isExcludedType(transaction.type) ||
    transaction.isLendingRepayment ||
    transaction.isCardPaymentSettlement ||
    transaction.investmentPurchase !== undefined ||
    transaction.investmentDisposal !== undefined
  );
}

/** The user's own share of a split; the full amount otherwise. */
export function effectiveAmount(transaction: Transaction): number {
  if (!transaction.isSplit) return transaction.amountMinor;
  return transaction.myPortionMinor ?? transaction.amountMinor;
}

/** Positive = the person owes you; negative = you owe them (`05` §5.1). */
export function ledgerSign(kind: LendingKind): 1 | -1 {
  switch (kind) {
    case "lent":
    case "repaymentMade":
      return 1;
    case "repaymentReceived":
    case "borrowed":
      return -1;
  }
}

/** Money leaving the account is an expense; money arriving is income. */
export function lendingTransactionType(kind: LendingKind): TransactionType {
  switch (kind) {
    case "lent":
    case "repaymentMade":
      return "expense";
    case "repaymentReceived":
    case "borrowed":
      return "income";
  }
}

export function cadenceStepMonths(cadence: Cadence): number {
  switch (cadence) {
    case "monthly":
      return 1;
    case "quarterly":
      return 3;
    case "halfYearly":
      return 6;
    case "yearly":
      return 12;
    case "daily":
      return 0;
  }
}

/** Daily reminders are not offered, matching `Cadence.reminderEligible`. */
export function isReminderEligible(cadence: Cadence): boolean {
  return cadence !== "daily";
}

/**
 * Event type for a source transaction (`MoneyEventSync.makeEvent(from:)`).
 * Verified against the Swift source, which differs from the table in `09` §8.1
 * for `lending`/`borrowing`; see the note there.
 */
export function transactionEventType(type: TransactionType, isSplit: boolean): EventType {
  switch (type) {
    case "income":
      return "income";
    case "expense":
      return isSplit ? "splitExpense" : "expense";
    case "selfTransfer":
      return "transfer";
    case "refund":
      return "refund";
    case "cashWithdrawal":
      return "cashWithdrawal";
    case "interest":
      return "interest";
    case "dividend":
      return "dividend";
    case "taxAndFee":
      return "taxAndFee";
    case "adjustment":
      return "adjustment";
  }
}

export function lendingEventType(kind: LendingKind): EventType {
  return kind === "lent" || kind === "repaymentReceived" ? "lending" : "borrowing";
}

export function cardPaymentEventType(type: CardPaymentType): EventType {
  return type === "billPayment" ? "creditCardPayment" : "cashWithdrawal";
}
