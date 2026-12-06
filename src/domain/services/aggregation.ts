/**
 * Flow, category and net-worth aggregation — ported from `DashboardView`,
 * `DetailedDashboardView` and `MonthlyReplayView` (`05` §10, §15, §16).
 *
 * D-09 corrections applied here:
 *  - every spend figure uses `effectiveAmount` (the user's split share);
 *  - historical balances reverse `balanceDelta` rather than the iOS inverted
 *    shortcut, for both card and non-card accounts;
 *  - card outstanding is subtracted from worth, never added.
 */

import { invariant } from "@/lib/assert";

import {
  addDays,
  addMonths,
  daysInMonth,
  monthPeriod,
  parseLocalDate,
  periodContains,
  previousMonthPeriods,
  sampleDates,
  startOfMonth,
  type LocalDate,
  type Period,
} from "../dates";
import { sumPaise, type Paise } from "../money";
import type { Account, CardPayment, Transaction, UUID } from "../models/entities";
import {
  effectiveAmount,
  isExpenseLike,
  isExcludedFromFlow,
  isIncomeLike,
  isTransferLike,
} from "../models/enums";
import { balanceDelta } from "./balance";

export type FlowTotals = {
  readonly incomeMinor: Paise;
  readonly grossExpenseMinor: Paise;
  readonly refundMinor: Paise;
  /** Gross expense minus refunds. May be negative for a refund-heavy period. */
  readonly netExpenseMinor: Paise;
};

export type CategoryTotal = {
  readonly categoryId: UUID | null;
  readonly totalMinor: Paise;
};

export type NetWorthBreakdown = {
  /** D-08: bank + cash + wallet. */
  readonly availableMinor: Paise;
  /** Sum of positive card debt. */
  readonly cardOutstandingMinor: Paise;
  /** D-08 canonical: available − card outstanding. */
  readonly netWorthMinor: Paise;
};

export type BalanceHistoryPoint = {
  readonly date: LocalDate;
  readonly availableMinor: Paise;
  readonly cardOutstandingMinor: Paise;
  readonly netWorthMinor: Paise;
};

export type BurnMetrics = {
  readonly liquidCashMinor: Paise;
  readonly monthlyBurnMinor: Paise;
  readonly monthlyIncomeMinor: Paise;
  readonly savingsRate: number | null;
  readonly safeToSpendMinor: Paise;
  readonly trailingThreeMonthAverageMinor: Paise | null;
  readonly projectedMonthSpendMinor: Paise;
  readonly yearlyProjectionMinor: Paise;
  readonly risk: "onTrack" | "watch" | "high" | "unknown";
};

function inPeriod(transaction: Transaction, period?: Period): boolean {
  return period ? periodContains(period, transaction.localDate) : true;
}

/** Income, gross expense and refunds for a period. */
export function flowTotals(transactions: readonly Transaction[], period?: Period): FlowTotals {
  let incomeMinor = 0;
  let grossExpenseMinor = 0;
  let refundMinor = 0;

  for (const transaction of transactions) {
    if (!inPeriod(transaction, period)) continue;
    if (isExcludedFromFlow(transaction)) continue;

    if (transaction.type === "refund") {
      refundMinor += effectiveAmount(transaction);
    } else if (isIncomeLike(transaction.type)) {
      incomeMinor += effectiveAmount(transaction);
    } else if (isExpenseLike(transaction.type)) {
      grossExpenseMinor += effectiveAmount(transaction);
    }
  }

  return {
    incomeMinor: sumPaise([incomeMinor]),
    grossExpenseMinor: sumPaise([grossExpenseMinor]),
    refundMinor: sumPaise([refundMinor]),
    netExpenseMinor: grossExpenseMinor - refundMinor,
  };
}

/**
 * Net category spend: expense-like minus refunds sharing the category, using
 * `effectiveAmount`. Uncategorized rows are returned under a `null` key so
 * `sum(all totals) === flowTotals().netExpenseMinor`.
 */
export function categoryTotals(
  transactions: readonly Transaction[],
  period?: Period,
): CategoryTotal[] {
  const totals = new Map<UUID | null, Paise>();

  for (const transaction of transactions) {
    if (!inPeriod(transaction, period)) continue;
    if (isExcludedFromFlow(transaction)) continue;

    const amount = effectiveAmount(transaction);
    if (isExpenseLike(transaction.type)) {
      const key = transaction.categoryId ?? null;
      totals.set(key, (totals.get(key) ?? 0) + amount);
    } else if (transaction.type === "refund") {
      const key = transaction.categoryId ?? null;
      totals.set(key, (totals.get(key) ?? 0) - amount);
    }
  }

  return [...totals.entries()]
    .map(([categoryId, totalMinor]) => ({ categoryId, totalMinor }))
    .sort((left, right) => right.totalMinor - left.totalMinor);
}

/** Expense-like spend without a category, netted against uncategorized refunds. */
export function uncategorizedTotal(transactions: readonly Transaction[], period?: Period): Paise {
  return (
    categoryTotals(transactions, period).find((entry) => entry.categoryId === null)?.totalMinor ?? 0
  );
}

/** D-08 worth breakdown for the current account balances. */
export function netWorthBreakdown(accounts: readonly Account[]): NetWorthBreakdown {
  let availableMinor = 0;
  let cardOutstandingMinor = 0;
  for (const account of accounts) {
    if (account.type === "creditCard") {
      cardOutstandingMinor += account.balanceMinor;
    } else {
      availableMinor += account.balanceMinor;
    }
  }
  return {
    availableMinor,
    cardOutstandingMinor,
    netWorthMinor: availableMinor - cardOutstandingMinor,
  };
}

/**
 * One account's balance at the end of `asOf`, derived from today's balance by
 * reversing every later effect. This is the corrected reconstruction for
 * G-13: `balance - Δ` for ordinary transactions, both legs for transfers, and
 * the direct card mutation for card payments.
 *
 * Transactions on `asOf` itself are *not* reversed, matching the iOS
 * `date > cutoff` comparison.
 */
export function historicalAccountBalance(
  account: Account,
  transactions: readonly Transaction[],
  asOf: LocalDate,
  cardPayments: readonly CardPayment[] = [],
): Paise {
  let balance = account.balanceMinor;

  for (const transaction of transactions) {
    if (transaction.localDate <= asOf) continue;

    if (isTransferLike(transaction.type)) {
      if (transaction.accountId === account.id) {
        balance -= balanceDelta(account.type, transaction.amountMinor, "expense");
      }
      if (transaction.toAccountId === account.id) {
        balance -= balanceDelta(account.type, transaction.amountMinor, "income");
      }
      continue;
    }

    if (transaction.accountId === account.id) {
      balance -= balanceDelta(account.type, transaction.amountMinor, transaction.type);
    }
  }

  for (const payment of cardPayments) {
    if (payment.cardId === account.id && payment.date > asOf) {
      // `CardPayment.record` mutates the card balance directly.
      balance += payment.amountMinor;
    }
  }

  return balance;
}

/** Historical D-08 worth at a date. */
export function historicalNetWorth(
  accounts: readonly Account[],
  transactions: readonly Transaction[],
  asOf: LocalDate,
  cardPayments: readonly CardPayment[] = [],
): NetWorthBreakdown {
  let availableMinor = 0;
  let cardOutstandingMinor = 0;
  for (const account of accounts) {
    const balance = historicalAccountBalance(account, transactions, asOf, cardPayments);
    if (account.type === "creditCard") {
      cardOutstandingMinor += balance;
    } else {
      availableMinor += balance;
    }
  }
  return {
    availableMinor,
    cardOutstandingMinor,
    netWorthMinor: availableMinor - cardOutstandingMinor,
  };
}

/** Evenly spaced balance-history points ending today (inclusive). */
export function balanceHistory(
  accounts: readonly Account[],
  transactions: readonly Transaction[],
  cardPayments: readonly CardPayment[],
  start: LocalDate,
  today: LocalDate,
  stepDays: number,
): BalanceHistoryPoint[] {
  invariant(stepDays >= 1, "History step must be at least one day");
  const dates = sampleDates(start, today, stepDays);
  return dates.map((date) => ({
    date,
    ...historicalNetWorth(accounts, transactions, date, cardPayments),
  }));
}

export type SevenDayChange = {
  readonly currentMinor: Paise;
  readonly pastMinor: Paise;
  readonly changePercent: number | null;
};

/**
 * Pinned-card seven-day change over non-card balances. Reverses `balanceDelta`
 * (G-13 fix) instead of the iOS `type == .income ? + : -` shortcut.
 */
export function sevenDayChange(
  accounts: readonly Account[],
  transactions: readonly Transaction[],
  today: LocalDate,
  cardPayments: readonly CardPayment[] = [],
  days = 7,
): SevenDayChange {
  invariant(days >= 0, "Lookback must not be negative");
  const currentMinor = totalNonCardBalance(accounts);
  const asOf = addDays(today, -days);
  const pastMinor = accounts
    .filter((account) => account.type !== "creditCard")
    .reduce(
      (total, account) =>
        total + historicalAccountBalance(account, transactions, asOf, cardPayments),
      0,
    );

  return {
    currentMinor,
    pastMinor,
    changePercent:
      pastMinor === 0 ? null : ((currentMinor - pastMinor) / Math.abs(pastMinor)) * 100,
  };
}

/** Total card debt. */
export function creditCardDue(accounts: readonly Account[]): Paise {
  return accounts
    .filter((account) => account.type === "creditCard")
    .reduce((total, account) => total + account.balanceMinor, 0);
}

/** Total non-card balance (bank + cash + wallet), the iOS pinned-card figure. */
export function totalNonCardBalance(accounts: readonly Account[]): Paise {
  return accounts
    .filter((account) => account.type !== "creditCard")
    .reduce((total, account) => total + account.balanceMinor, 0);
}

/**
 * Spend and savings metrics for the current calendar month (Analyze card).
 * `commitmentsMinor` is supplied by `duesService` so this module stays
 * independent of occurrence generation.
 */
export function burnMetrics(
  accounts: readonly Account[],
  transactions: readonly Transaction[],
  today: LocalDate,
  commitmentsMinor: Paise,
): BurnMetrics {
  const period = monthPeriod(today);
  const current = flowTotals(transactions, period);
  const liquidCashMinor = totalNonCardBalance(accounts);
  const monthlyBurnMinor = current.netExpenseMinor;
  const monthlyIncomeMinor = current.incomeMinor;
  const savingsRate =
    monthlyIncomeMinor > 0 ? (monthlyIncomeMinor - monthlyBurnMinor) / monthlyIncomeMinor : null;

  let trailingTotal = 0;
  let trailingCount = 0;
  for (const previous of previousMonthPeriods(today, 3)) {
    trailingTotal += flowTotals(transactions, previous).netExpenseMinor;
    trailingCount += 1;
  }
  const trailingThreeMonthAverageMinor =
    trailingCount > 0 ? Math.round(trailingTotal / trailingCount) : null;

  const { day } = parseLocalDate(today);
  const daysElapsed = Math.max(day, 1);
  const daysInCurrentMonth = daysInMonth(parseLocalDate(today).year, parseLocalDate(today).month);
  const projectedMonthSpendMinor = Math.round(
    (monthlyBurnMinor / daysElapsed) * daysInCurrentMonth,
  );

  let risk: BurnMetrics["risk"] = "unknown";
  if (trailingThreeMonthAverageMinor !== null && trailingThreeMonthAverageMinor > 0) {
    const ratio = projectedMonthSpendMinor / trailingThreeMonthAverageMinor;
    risk = ratio < 1 ? "onTrack" : ratio < 1.25 ? "watch" : "high";
  }

  return {
    liquidCashMinor,
    monthlyBurnMinor,
    monthlyIncomeMinor,
    savingsRate,
    safeToSpendMinor: liquidCashMinor - commitmentsMinor,
    trailingThreeMonthAverageMinor,
    projectedMonthSpendMinor,
    yearlyProjectionMinor: projectedMonthSpendMinor * 12,
    risk,
  };
}

/** Daily spend in a period, keyed by local date, using effective amounts. */
export function dailySpend(
  transactions: readonly Transaction[],
  period: Period,
): ReadonlyMap<LocalDate, Paise> {
  const totals = new Map<LocalDate, Paise>();
  for (const transaction of transactions) {
    if (!periodContains(period, transaction.localDate)) continue;
    if (isExcludedFromFlow(transaction)) continue;
    if (isExpenseLike(transaction.type)) {
      totals.set(
        transaction.localDate,
        (totals.get(transaction.localDate) ?? 0) + effectiveAmount(transaction),
      );
    } else if (transaction.type === "refund") {
      totals.set(
        transaction.localDate,
        (totals.get(transaction.localDate) ?? 0) - effectiveAmount(transaction),
      );
    }
  }
  return totals;
}

/** Spend by payment method; excluded transfers/lending/card-settlements are not counted. */
export function paymentMethodBreakdown(
  transactions: readonly Transaction[],
): { name: string; amountMinor: Paise }[] {
  const totals = new Map<string, Paise>();
  for (const transaction of transactions) {
    if (isExcludedFromFlow(transaction) || !isExpenseLike(transaction.type)) continue;
    const name = transaction.paymentMethod ?? "other";
    totals.set(name, (totals.get(name) ?? 0) + effectiveAmount(transaction));
  }
  return [...totals.entries()]
    .map(([name, amountMinor]) => ({ name, amountMinor }))
    .sort((a, b) => b.amountMinor - a.amountMinor || a.name.localeCompare(b.name));
}

/** Cumulative spend this month vs last month, day-aligned (FP-AN-011). */
export function cumulativeSpendThisMonthVsLastMonth(
  transactions: readonly Transaction[],
  today: LocalDate,
): { day: number; currentMinor: Paise; previousMinor: Paise }[] {
  const currentPeriod = monthPeriod(today);
  const previousPeriod = previousMonthPeriods(today, 1)[0];
  const currentDaily = dailySpend(transactions, currentPeriod);
  const previousDaily = previousPeriod
    ? dailySpend(transactions, previousPeriod)
    : new Map<LocalDate, Paise>();
  const elapsed = Math.max(1, parseLocalDate(today).day);
  const result: { day: number; currentMinor: Paise; previousMinor: Paise }[] = [];
  let currentTotal = 0;
  let previousTotal = 0;
  for (let day = 1; day <= elapsed; day += 1) {
    const currentDate = addDays(currentPeriod.start, day - 1);
    const previousDate = previousPeriod ? addDays(previousPeriod.start, day - 1) : "";
    currentTotal += currentDaily.get(currentDate) ?? 0;
    previousTotal += previousDate ? (previousDaily.get(previousDate) ?? 0) : 0;
    result.push({ day, currentMinor: currentTotal, previousMinor: previousTotal });
  }
  return result;
}

export type IncomeExpenseBucket = {
  readonly month: LocalDate;
  readonly incomeMinor: Paise;
  readonly expenseMinor: Paise;
};

/** Income vs net expense per calendar month, oldest first. */
export function monthlyIncomeExpense(
  transactions: readonly Transaction[],
  firstMonth: LocalDate,
  lastMonth: LocalDate,
): IncomeExpenseBucket[] {
  const buckets: IncomeExpenseBucket[] = [];
  let cursor = startOfMonth(firstMonth);
  const end = startOfMonth(lastMonth);

  for (let guard = 0; guard < 1_000; guard += 1) {
    if (cursor > end) break;
    const totals = flowTotals(transactions, { start: cursor, endExclusive: addMonths(cursor, 1) });
    buckets.push({
      month: cursor,
      incomeMinor: totals.incomeMinor,
      expenseMinor: totals.netExpenseMinor,
    });
    cursor = addMonths(cursor, 1);
  }
  return buckets;
}
