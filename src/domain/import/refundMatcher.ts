/**
 * Deterministic refund matching — ported from
 * `EmailTransactionParser.matchRefund` (`05` §11). Runs only for credits and
 * never against a debit already claimed by another refund.
 *
 * Amounts are integer paise, so the iOS `0.01` rupee tolerance is exactly one
 * paise.
 */

import { diffDays, type LocalDate } from "../dates";
import type { Transaction, UUID } from "../models/entities";
import { isExpenseLike, isExcludedFromFlow } from "../models/enums";

export const REFUND_WINDOW_DAYS = 30;

export type ParsedCandidate = {
  readonly amountMinor: number;
  readonly type: "income" | "expense" | "refund";
  readonly localDate: LocalDate;
  readonly merchantName?: string;
  readonly note?: string;
  readonly categoryId?: UUID;
};

export type RefundMatch = {
  readonly candidate: ParsedCandidate;
  readonly matched: Transaction | null;
};

const REVERSAL_KEYWORDS = ["reversal", "reversed", "refund", "chargeback", "charge back"];

function normalized(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim().toLowerCase();
  return trimmed.length === 0 ? undefined : trimmed;
}

function namesAreSimilar(left: string, right: string): boolean {
  return left.includes(right) || right.includes(left);
}

function merchantMatches(candidate: ParsedCandidate, debit: Transaction): boolean {
  const creditMerchant = normalized(candidate.merchantName);
  if (!creditMerchant) return false;
  const debitMerchant = normalized(debit.merchantName);
  if (debitMerchant && namesAreSimilar(creditMerchant, debitMerchant)) return true;
  const debitNote = normalized(debit.note);
  return debitNote ? namesAreSimilar(creditMerchant, debitNote) : false;
}

function looksLikeReversalOrRefund(candidate: ParsedCandidate): boolean {
  const text = normalized(candidate.merchantName) ?? normalized(candidate.note);
  if (!text) return false;
  return REVERSAL_KEYWORDS.some((keyword) => text.includes(keyword));
}

function withinRefundWindow(debitDate: LocalDate, creditDate: LocalDate): boolean {
  const days = diffDays(debitDate, creditDate);
  return days >= 0 && days <= REFUND_WINDOW_DAYS;
}

/** Reclassifies an income candidate as a refund when a debit qualifies. */
export function matchRefund(
  candidate: ParsedCandidate,
  transactions: readonly Transaction[],
): RefundMatch {
  if (candidate.type !== "income") return { candidate, matched: null };

  const claimed = new Set(
    transactions
      .map((transaction) => transaction.refundedTransactionId)
      .filter((id): id is UUID => id !== undefined),
  );

  const eligible = transactions.filter((debit) => {
    if (!isExpenseLike(debit.type) || isExcludedFromFlow(debit)) return false;
    if (claimed.has(debit.id)) return false;
    if (candidate.amountMinor > debit.amountMinor + 1) return false;
    if (!withinRefundWindow(debit.localDate, candidate.localDate)) return false;
    return merchantMatches(candidate, debit) || looksLikeReversalOrRefund(candidate);
  });

  const matched = eligible.reduce<Transaction | null>((best, debit) => {
    if (!best) return debit;
    const bestGap = best.amountMinor - candidate.amountMinor;
    const gap = debit.amountMinor - candidate.amountMinor;
    // Matches the Swift `abs(gap difference) > 0.01` tie window: gaps within
    // one paise are treated as equal, then the most recent debit wins.
    if (Math.abs(gap - bestGap) > 1) return gap < bestGap ? debit : best;
    return debit.localDate > best.localDate ? debit : best;
  }, null);

  if (!matched) return { candidate, matched: null };

  return {
    candidate: {
      ...candidate,
      type: "refund",
      ...(matched.categoryId ? { categoryId: matched.categoryId } : {}),
    },
    matched,
  };
}
