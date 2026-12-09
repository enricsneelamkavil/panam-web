/**
 * Pure derived presentation helpers for the Profile page.
 *
 * Spending always reuses the shared aggregation engine (`flowTotals` /
 * `categoryTotals`); nothing here redefines what counts as spending.
 */

import {
  addDays,
  addMonths,
  daysBetweenInclusive,
  periodContains,
  type LocalDate,
  type Period,
} from "@/domain/dates";
import type { Transaction } from "@/domain/models/entities";
import { isExpenseLike, isExcludedFromFlow } from "@/domain/models/enums";
import { categoryTotals, flowTotals } from "@/domain/services/aggregation";

export type ProfilePeriodMode = "calendar" | "financial";

export type ProfilePeriodStats = {
  /** Net expense (expense-like minus refunds) for the period, in integer paise. */
  readonly totalSpendingMinor: number;
  /** Every recorded transaction dated inside the period, all types. */
  readonly transactionCount: number;
  /** Recorded expense-like transactions that are not excluded from flow. */
  readonly spendingTransactionCount: number;
  /** Distinct calendar dates with at least one recorded transaction. */
  readonly distinctTransactionDays: number;
  /** Highest positive category total; `categoryId` null means uncategorized. */
  readonly topCategory: { readonly categoryId: string | null; readonly totalMinor: number } | null;
  /** Net spending divided by elapsed calendar days in the period; integer paise. */
  readonly averageDailySpendingMinor: number;
  /** Denominator used for `averageDailySpendingMinor`. */
  readonly elapsedDays: number;
};

export type MonthlySpendingPoint = {
  /** `YYYY-MM`. */
  readonly key: string;
  readonly label: string;
  readonly amountMinor: number;
};

const MONTH_LABELS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

/** Calendar year or Indian financial year (April 1 – March 31) containing `today`. */
export function profilePeriod(mode: ProfilePeriodMode, today: LocalDate): Period {
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  if (mode === "calendar") {
    return { start: `${year}-01-01`, endExclusive: `${year + 1}-01-01` };
  }
  const startYear = month >= 4 ? year : year - 1;
  return { start: `${startYear}-04-01`, endExclusive: `${startYear + 1}-04-01` };
}

export function profilePeriodLabel(mode: ProfilePeriodMode, period: Period): string {
  if (mode === "calendar") return `Calendar year ${period.start.slice(0, 4)}`;
  const startYear = Number(period.start.slice(0, 4));
  const endTwoDigit = String(startYear + 1).slice(-2);
  return `FY ${startYear}–${endTwoDigit}`;
}

/** Elapsed calendar days inside `period`, counting today; never counts future days. */
export function elapsedDaysInPeriod(period: Period, today: LocalDate): number {
  if (today < period.start) return 0;
  const periodEndInclusive = addDays(period.endExclusive, -1);
  const elapsedThrough = today < period.endExclusive ? today : periodEndInclusive;
  return daysBetweenInclusive(period.start, elapsedThrough);
}

/** Round-half-up integer division for integer paise; zero denominators are safe. */
export function roundDivInteger(numerator: number, denominator: number): number {
  if (denominator === 0) return 0;
  const negative = numerator < 0;
  const n = Math.abs(numerator);
  const remainder = n % denominator;
  const quotient = (n - remainder) / denominator;
  const rounded = quotient + (remainder * 2 >= denominator ? 1 : 0);
  return negative ? -rounded : rounded;
}

export function profilePeriodStats(
  transactions: readonly Transaction[],
  period: Period,
  today: LocalDate,
): ProfilePeriodStats {
  const inPeriod = transactions.filter((t) => periodContains(period, t.localDate));

  const totalSpendingMinor = flowTotals(inPeriod, period).netExpenseMinor;

  let spendingTransactionCount = 0;
  const distinctDays = new Set<LocalDate>();
  for (const transaction of inPeriod) {
    distinctDays.add(transaction.localDate);
    if (!isExcludedFromFlow(transaction) && isExpenseLike(transaction.type)) {
      spendingTransactionCount += 1;
    }
  }

  const topCategoryTotal = categoryTotals(inPeriod, period).find((entry) => entry.totalMinor > 0);

  const elapsedDays = elapsedDaysInPeriod(period, today);

  return {
    totalSpendingMinor,
    transactionCount: inPeriod.length,
    spendingTransactionCount,
    distinctTransactionDays: distinctDays.size,
    topCategory: topCategoryTotal
      ? { categoryId: topCategoryTotal.categoryId, totalMinor: topCategoryTotal.totalMinor }
      : null,
    averageDailySpendingMinor: roundDivInteger(totalSpendingMinor, elapsedDays),
    elapsedDays,
  };
}

/** One spending total per month inside `period` (12 months for full-year periods). */
export function monthlySpending(
  transactions: readonly Transaction[],
  period: Period,
): MonthlySpendingPoint[] {
  const points: MonthlySpendingPoint[] = [];
  let cursor = period.start;
  let guard = 0;
  while (cursor < period.endExclusive && guard < 1_000) {
    const nextMonth = addMonths(cursor, 1);
    const sliceEndExclusive = nextMonth < period.endExclusive ? nextMonth : period.endExclusive;
    const monthNumber = Number(cursor.slice(5, 7));
    points.push({
      key: cursor.slice(0, 7),
      label: MONTH_LABELS[monthNumber - 1] ?? cursor.slice(0, 7),
      amountMinor: flowTotals(transactions, { start: cursor, endExclusive: sliceEndExclusive })
        .netExpenseMinor,
    });
    cursor = nextMonth;
    guard += 1;
  }
  return points;
}
