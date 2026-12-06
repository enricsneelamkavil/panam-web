/**
 * Statement reconciliation — ported from `StatementReconciler.reconcile`
 * (`05` §13.4).
 *
 * A line matches an existing transaction on ±1 day, exact paise, matching
 * debit/credit direction and, when the line names a last-4, the resolved
 * account. Unmatched credits run through refund matching before review.
 */

import { diffDays, type LocalDate } from "../dates";
import type { Account, Transaction, UUID } from "../models/entities";
import { isIncomeLike } from "../models/enums";
import { matchRefund, type ParsedCandidate } from "./refundMatcher";

export const DATE_TOLERANCE_DAYS = 1;

export type StatementLineItem = {
  readonly amountMinor: number;
  readonly isCredit: boolean;
  readonly localDate: LocalDate;
  readonly description: string;
  readonly lastFourDigits?: string;
  readonly sourceText?: string;
  readonly sourceLine?: number;
};

export type StatementCandidate = {
  readonly rawDescription: string;
  readonly parsed: ParsedCandidate;
  readonly matchedRefundTransactionId: UUID | null;
};

export type ReconcileResult = {
  readonly matchedCount: number;
  readonly unmatched: readonly StatementCandidate[];
};

function resolveAccount(
  lastFourDigits: string | undefined,
  accounts: readonly Account[],
): Account | undefined {
  const trimmed = lastFourDigits?.trim() ?? "";
  if (trimmed.length === 0) return undefined;
  return accounts.find((account) => account.lastFourDigits === trimmed);
}

function withinTolerance(left: LocalDate, right: LocalDate): boolean {
  return Math.abs(diffDays(left, right)) <= DATE_TOLERANCE_DAYS;
}

function directionMatches(entry: StatementLineItem, transaction: Transaction): boolean {
  return entry.isCredit === isIncomeLike(transaction.type);
}

export function isStatementLineMatched(
  entry: StatementLineItem,
  transactions: readonly Transaction[],
  accounts: readonly Account[],
): boolean {
  const resolvedAccount = resolveAccount(entry.lastFourDigits, accounts);
  return transactions.some((transaction) => {
    if (!withinTolerance(transaction.localDate, entry.localDate)) return false;
    if (transaction.amountMinor !== entry.amountMinor) return false;
    if (!directionMatches(entry, transaction)) return false;
    if (resolvedAccount) return transaction.accountId === resolvedAccount.id;
    return true;
  });
}

/** Builds the review candidate, applying refund matching to credits. */
export function candidateForLine(
  entry: StatementLineItem,
  transactions: readonly Transaction[],
): StatementCandidate {
  const parsed: ParsedCandidate = {
    amountMinor: entry.amountMinor,
    type: entry.isCredit ? "income" : "expense",
    localDate: entry.localDate,
    merchantName: entry.description,
    note: entry.description,
  };

  if (!entry.isCredit) {
    return {
      rawDescription: entry.description,
      parsed,
      matchedRefundTransactionId: null,
    };
  }

  const { candidate, matched } = matchRefund(parsed, transactions);
  return {
    rawDescription: entry.description,
    parsed: candidate,
    matchedRefundTransactionId: matched?.id ?? null,
  };
}

export function reconcileStatement(
  entries: readonly StatementLineItem[],
  transactions: readonly Transaction[],
  accounts: readonly Account[],
): ReconcileResult {
  let matchedCount = 0;
  const unmatched: StatementCandidate[] = [];

  for (const entry of entries) {
    if (isStatementLineMatched(entry, transactions, accounts)) {
      matchedCount += 1;
    } else {
      unmatched.push(candidateForLine(entry, transactions));
    }
  }

  return { matchedCount, unmatched };
}
