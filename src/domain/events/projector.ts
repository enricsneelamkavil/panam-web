/**
 * Source → `MoneyEvent` projection — ported from
 * `Panam/Models/MoneyEventSync.swift` (`09` §8.1, G-15).
 *
 * The mapping deliberately preserves the iOS lossiness: `lending` vs
 * `borrowing` does not keep the repayment direction, and card purchases are
 * plain `expense` events because the Swift sync never emitted
 * `creditCardPurchase`. `sourceType`/`sourceId` remain available for a richer
 * filter later.
 */

import { startOfLocalDayInstant } from "../dates";
import type {
  CardPayment,
  CreditCardEMI,
  Draft,
  EMIInstallment,
  EventType,
  Investment,
  InvestmentOccurrence,
  LendingEntry,
  Loan,
  LoanInstallment,
  MoneyEvent,
  RecurringOccurrence,
  RecurringPayment,
  Transaction,
} from "../models/entities";
import { cardPaymentEventType, lendingEventType, transactionEventType } from "../models/enums";

function tokensFor(...parts: readonly (string | undefined)[]): string[] {
  const tokens = new Set<string>();
  for (const part of parts) {
    if (!part) continue;
    for (const token of part.toLowerCase().split(/[^a-z0-9]+/)) {
      if (token.length >= 2) tokens.add(token);
    }
  }
  return [...tokens].sort();
}

/** Transaction event, matching `makeEvent(from tx:)`. */
export function projectTransaction(transaction: Transaction): Draft<MoneyEvent> {
  const type = transaction.investmentDisposal
    ? "investmentProceeds"
    : transaction.investmentPurchase
      ? "investment"
      : transactionEventType(transaction.type, transaction.isSplit);
  return {
    type,
    amountMinor: transaction.amountMinor,
    occurredAt: transaction.occurredAt,
    localDate: transaction.localDate,
    note: transaction.note,
    ...(transaction.accountId ? { accountId: transaction.accountId } : {}),
    ...(transaction.toAccountId ? { toAccountId: transaction.toAccountId } : {}),
    ...(transaction.categoryId ? { categoryId: transaction.categoryId } : {}),
    ...(transaction.merchantName ? { merchant: transaction.merchantName } : {}),
    ...(transaction.paymentMethod ? { paymentMethod: transaction.paymentMethod } : {}),
    ...(transaction.upiApp ? { upiApp: transaction.upiApp } : {}),
    isSplit: transaction.isSplit,
    ...(transaction.myPortionMinor !== undefined
      ? { myPortionMinor: transaction.myPortionMinor }
      : {}),
    sourceType: "transaction",
    sourceId: transaction.id,
    tokens: tokensFor(transaction.note, transaction.merchantName, type),
  };
}

/**
 * Paid recurring occurrence. Precedence is verified from Swift: income first,
 * then "insurance" in the category name, then subscription, then expense.
 */
export function projectRecurringOccurrence(
  payment: RecurringPayment,
  occurrence: RecurringOccurrence,
  categoryName?: string,
): Draft<MoneyEvent> {
  const type: EventType = payment.isIncome
    ? "income"
    : (categoryName ?? "").toLowerCase().includes("insurance")
      ? "insurancePremium"
      : payment.isSubscription
        ? "subscription"
        : "expense";
  const localDate = occurrence.paidDate ?? occurrence.dueDate;
  return {
    type,
    amountMinor: occurrence.actualAmountMinor ?? occurrence.expectedAmountMinor,
    occurredAt: startOfLocalDayInstant(localDate),
    localDate,
    note: payment.name,
    ...(payment.accountId ? { accountId: payment.accountId } : {}),
    ...(payment.categoryId ? { categoryId: payment.categoryId } : {}),
    isSplit: false,
    sourceType: "recurring",
    sourceId: occurrence.id,
    tokens: tokensFor(payment.name, type),
  };
}

export function projectInvestmentOccurrence(
  investment: Investment,
  occurrence: InvestmentOccurrence,
): Draft<MoneyEvent> {
  const localDate = occurrence.contributedDate ?? occurrence.dueDate;
  return {
    type: "investment",
    amountMinor: occurrence.actualAmountMinor ?? occurrence.expectedAmountMinor,
    occurredAt: startOfLocalDayInstant(localDate),
    localDate,
    note: investment.name,
    ...(investment.accountId ? { accountId: investment.accountId } : {}),
    isSplit: false,
    sourceType: "investment",
    sourceId: occurrence.id,
    tokens: tokensFor(investment.name, "investment"),
  };
}

export function projectLendingEntry(entry: LendingEntry): Draft<MoneyEvent> {
  return {
    type: lendingEventType(entry.kind),
    amountMinor: entry.amountMinor,
    occurredAt: entry.occurredAt,
    localDate: entry.localDate,
    note: entry.note,
    ...(entry.personId ? { personId: entry.personId } : {}),
    isSplit: false,
    sourceType: "lending",
    sourceId: entry.id,
    tokens: tokensFor(entry.note, entry.kind),
  };
}

export function projectEmiInstallment(
  emi: CreditCardEMI,
  installment: EMIInstallment,
): Draft<MoneyEvent> {
  const localDate = installment.paidDate ?? installment.dueDate;
  return {
    type: "emi",
    amountMinor: installment.amountMinor,
    occurredAt: startOfLocalDayInstant(localDate),
    localDate,
    note: emi.name,
    ...(emi.accountId ? { accountId: emi.accountId } : {}),
    isSplit: false,
    sourceType: "emi",
    sourceId: installment.id,
    tokens: tokensFor(emi.name, "emi"),
  };
}

export function projectLoanInstallment(
  loan: Loan,
  installment: LoanInstallment,
): Draft<MoneyEvent> {
  const localDate = installment.paidDate ?? installment.dueDate;
  return {
    type: "loan",
    amountMinor: installment.amountMinor,
    occurredAt: startOfLocalDayInstant(localDate),
    localDate,
    note: loan.name,
    ...(loan.accountId ? { accountId: loan.accountId } : {}),
    isSplit: false,
    sourceType: "loan",
    sourceId: installment.id,
    tokens: tokensFor(loan.name, "loan", "emi"),
  };
}

export function projectCardPayment(payment: CardPayment): Draft<MoneyEvent> {
  return {
    type: cardPaymentEventType(payment.type),
    amountMinor: payment.amountMinor,
    occurredAt: startOfLocalDayInstant(payment.date),
    localDate: payment.date,
    note: payment.note,
    ...(payment.sourceAccountId ? { accountId: payment.sourceAccountId } : {}),
    ...(payment.cardId ? { toAccountId: payment.cardId } : {}),
    isSplit: false,
    sourceType: "cardPayment",
    sourceId: payment.id,
    tokens: tokensFor(payment.note, payment.type),
  };
}
