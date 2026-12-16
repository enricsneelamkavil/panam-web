/**
 * Year Review financial summary — read-only composition over existing domain
 * aggregation primitives. No new accounting engine, no screen-local math.
 *
 * Builds an annual period (calendar year or Indian financial year), applies an
 * effective calculation cutoff (`today`) so future-dated transactions are
 * excluded from actual-to-date summaries, and reports period completeness.
 *
 * Pure domain logic: no React, Dexie, or network.
 */

import { addDays, addMonths, type LocalDate, type Period } from "../dates";
import { sumPaise, type Paise } from "../money";
import type { Transaction } from "../models/entities";
import {
  categoryTotals,
  flowTotals,
  monthlyIncomeExpense,
  type FlowTotals,
  type IncomeExpenseBucket,
} from "./aggregation";
import { derivedMerchants, type MerchantTotal } from "./master-data";

/** Calendar year or Indian financial year (April 1 – March 31). */
export type YearPeriodMode = "calendar" | "financial";

/** The period selected for a Year Review (inclusive start, exclusive end). */
export type YearPeriod = {
  readonly mode: YearPeriodMode;
  readonly year: number;
  /** Label shown to the user (e.g. "Calendar year 2025" or "FY 2025–26"). */
  readonly label: string;
  readonly start: LocalDate;
  readonly endExclusive: LocalDate;
};

/** Annual summary, computed actual-to-date (transactions on/before `today`). */
export type YearReviewSummary = {
  readonly period: YearPeriod;
  /** Effective calculation cutoff (transactions dated after this are excluded). */
  readonly effectiveCutoff: LocalDate;
  /** True when the full period has elapsed (today >= endExclusive). */
  readonly isPeriodComplete: boolean;
  /** Transactions within the full period but dated after `today`. */
  readonly futureDatedTransactionCount: number;
  /** Totals computed actual-to-date. */
  readonly flow: FlowTotals;
  /** Net cash flow = income − net expense. */
  readonly netCashFlowMinor: Paise;
  /** Cash-flow surplus rate (net cash flow / income), only when income > 0. */
  readonly surplusRate: number | null;
  /** Monthly income/expense buckets for the 12 months of the period. */
  readonly monthly: IncomeExpenseBucket[];
  /** Month with the highest expense, or null when no spending. */
  readonly highestSpendingMonth: {
    readonly month: LocalDate;
    readonly amountMinor: Paise;
  } | null;
  /** Category expense breakdown (includes uncategorized under `null`). */
  readonly categories: { readonly categoryId: string | null; totalMinor: Paise }[];
  /** Uncategorized expense amount (net of uncategorized refunds). */
  readonly uncategorizedMinor: Paise;
  /** Top spending category (categorized only), or null. */
  readonly topSpendingCategory:
    | { readonly categoryId: string; readonly totalMinor: Paise }
    | null;
  /** Top merchants by spend within the period (existing supported data only). */
  readonly topMerchants: MerchantTotal[];
};

/** Resolve an annual period for `mode` and `year`. */
export function yearPeriod(mode: YearPeriodMode, year: number): YearPeriod {
  let start: LocalDate;
  let endExclusive: LocalDate;
  let label: string;
  if (mode === "calendar") {
    start = `${String(year).padStart(4, "0")}-01-01`;
    endExclusive = `${String(year + 1).padStart(4, "0")}-01-01`;
    label = `Calendar year ${year}`;
  } else {
    // Indian financial year: April 1 of `year` through March 31 of `year + 1`.
    start = `${String(year).padStart(4, "0")}-04-01`;
    endExclusive = `${String(year + 1).padStart(4, "0")}-04-01`;
    const endTwoDigit = String(year + 1).slice(-2);
    label = `FY ${year}–${endTwoDigit}`;
  }
  return { mode, year, label, start, endExclusive };
}

/** Build the effective (actual-to-date) period bounded by `today`. */
function effectivePeriod(period: YearPeriod, today: LocalDate): Period {
  const endExclusive =
    today < period.endExclusive ? addDays(today, 1) : period.endExclusive;
  return { start: period.start, endExclusive };
}

/** Transactions within the effective actual-to-date period. */
function effectiveTransactions(
  transactions: readonly Transaction[],
  period: YearPeriod,
  today: LocalDate,
): Transaction[] {
  return transactions.filter(
    (tx) =>
      tx.localDate >= period.start &&
      tx.localDate <= today &&
      tx.localDate < period.endExclusive,
  );
}

/** Transactions within the full selected period (used for future-date disclosure). */
function fullPeriodTransactions(
  transactions: readonly Transaction[],
  period: YearPeriod,
): Transaction[] {
  return transactions.filter(
    (tx) => tx.localDate >= period.start && tx.localDate < period.endExclusive,
  );
}

/**
 * Compose a Year Review summary for the selected period, actual to `today`.
 *
 * Reuses `flowTotals`, `categoryTotals`, `monthlyIncomeExpense`, annual period
 * boundaries, and `derivedMerchants`. No parallel aggregation engine.
 */
export function yearReview(
  transactions: readonly Transaction[],
  period: YearPeriod,
  today: LocalDate,
): YearReviewSummary {
  const eff = effectivePeriod(period, today);
  const inPeriod = effectiveTransactions(transactions, period, today);
  const fullPeriod = fullPeriodTransactions(transactions, period);

  const flow = flowTotals(inPeriod, eff);
  const netCashFlowMinor = flow.incomeMinor - flow.netExpenseMinor;
  const surplusRate =
    flow.incomeMinor > 0 ? netCashFlowMinor / flow.incomeMinor : null;

  const monthly = monthlyIncomeExpense(
    inPeriod,
    period.start,
    addMonths(period.start, 11),
  );

  const highestSpendingMonth = monthly.reduce<{
    month: LocalDate;
    amountMinor: Paise;
  } | null>((best, bucket) => {
    if (bucket.expenseMinor <= 0) return best;
    if (!best || bucket.expenseMinor > best.amountMinor) {
      return { month: bucket.month, amountMinor: bucket.expenseMinor };
    }
    return best;
  }, null);

  const cats = categoryTotals(inPeriod, eff);
  const uncategorizedMinor =
    cats.find((entry) => entry.categoryId === null)?.totalMinor ?? 0;
  const topSpendingCategory = cats
    .filter((entry) => entry.categoryId !== null && entry.totalMinor > 0)
    .reduce<{ categoryId: string; totalMinor: Paise } | null>((best, entry) => {
      if (!best || entry.totalMinor > best.totalMinor) {
        return { categoryId: entry.categoryId!, totalMinor: entry.totalMinor };
      }
      return best;
    }, null);

  const topMerchants = derivedMerchants(inPeriod);

  return {
    period,
    effectiveCutoff: today,
    isPeriodComplete: !(today < period.endExclusive),
    futureDatedTransactionCount: fullPeriod.filter(
      (tx) => tx.localDate > today,
    ).length,
    flow,
    netCashFlowMinor: sumPaise([netCashFlowMinor]),
    surplusRate,
    monthly,
    highestSpendingMonth,
    categories: cats,
    uncategorizedMinor,
    topSpendingCategory,
    topMerchants,
  };
}
