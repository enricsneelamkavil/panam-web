/**
 * Monthly replay — ported from `MonthlyReplayView` (`05` §16).
 *
 * Totals follow the iOS event-type buckets. Savings is the documented
 * approximation: income − purchases − bills − investments. Net worth uses the
 * corrected historical reconstruction from `aggregation` (G-13), not the
 * view's third divergent formula.
 */

import {
  addDays,
  addMonths,
  monthKey,
  monthPeriod,
  periodContains,
  previousMonthPeriods,
  startOfMonth,
  type LocalDate,
  type Period,
} from "../dates";
import type {
  Account,
  CardPayment,
  LocalDate as LocalDateAlias,
  MoneyEvent,
  RecurringPayment,
  Transaction,
  UUID,
} from "../models/entities";
import { historicalNetWorth } from "./aggregation";

export type ReplayInput = {
  readonly events: readonly MoneyEvent[];
  readonly accounts: readonly Account[];
  readonly transactions: readonly Transaction[];
  readonly cardPayments: readonly CardPayment[];
  readonly recurringPayments: readonly RecurringPayment[];
  readonly today: LocalDate;
  readonly month?: LocalDate;
  readonly categoryNames?: ReadonlyMap<UUID, string>;
};

export type ReplayAmount = { readonly name: string; readonly amountMinor: number };

export type MonthlyReplay = {
  readonly monthStart: LocalDate;
  readonly period: Period;
  readonly incomeMinor: number;
  readonly purchasesMinor: number;
  readonly investedMinor: number;
  readonly billsMinor: number;
  readonly savingsMinor: number;
  readonly incomeItems: readonly ReplayAmount[];
  readonly majorPurchases: readonly ReplayAmount[];
  readonly investmentsByInstrument: readonly ReplayAmount[];
  readonly billsByType: readonly ReplayAmount[];
  readonly netWorthStartMinor: number;
  readonly netWorthEndMinor: number;
  readonly netWorthChangeMinor: number;
  readonly insights: readonly string[];
  readonly isAtLastCompletedMonth: boolean;
};

const PURCHASE_TYPES = new Set(["expense", "creditCardPurchase", "splitExpense"]);
const INCOME_TYPES = new Set(["income", "interest", "dividend"]);
const BILL_TYPES = new Set([
  "subscription",
  "insurancePremium",
  "emi",
  "loan",
  "creditCardPayment",
]);

const BILL_LABELS: Readonly<Record<string, string>> = {
  subscription: "Subscriptions",
  insurancePremium: "Insurance",
  emi: "EMIs",
  loan: "Loan EMIs",
  creditCardPayment: "Card Payments",
};

export function lastCompletedMonthStart(today: LocalDate): LocalDate {
  return addMonths(startOfMonth(today), -1);
}

function eventsInPeriod(events: readonly MoneyEvent[], period: Period): MoneyEvent[] {
  return events.filter((event) => periodContains(period, event.localDate));
}

function groupAmounts(
  events: readonly MoneyEvent[],
  keyFor: (event: MoneyEvent) => string,
): ReplayAmount[] {
  const totals = new Map<string, number>();
  for (const event of events) {
    const key = keyFor(event);
    totals.set(key, (totals.get(key) ?? 0) + event.amountMinor);
  }
  return [...totals.entries()]
    .map(([name, amountMinor]) => ({ name, amountMinor }))
    .sort((left, right) => right.amountMinor - left.amountMinor);
}

function spendPaceInsight(currentMinor: number, trailing: readonly number[]): string | null {
  if (trailing.length === 0) return null;
  const average = trailing.reduce((total, value) => total + value, 0) / trailing.length;
  if (average <= 0) return null;
  const ratio = currentMinor / average;
  if (ratio > 1.2) {
    return `Total spend was ${Math.round((ratio - 1) * 100)}% above the 3-month average — a high-spend month.`;
  }
  if (ratio < 0.8) {
    return `Total spend was ${Math.round((1 - ratio) * 100)}% below the 3-month average — a lean month.`;
  }
  return "Total spend was in line with the 3-month average.";
}

function topCategoryInsight(
  current: readonly MoneyEvent[],
  previous: readonly MoneyEvent[],
  categoryName: (event: MoneyEvent) => string,
): string | null {
  const ranked = groupAmounts(
    current.filter((event) => PURCHASE_TYPES.has(event.type)),
    categoryName,
  );
  const top = ranked[0];
  if (!top) return null;

  const previousTotal = previous
    .filter((event) => PURCHASE_TYPES.has(event.type) && categoryName(event) === top.name)
    .reduce((total, event) => total + event.amountMinor, 0);

  if (previousTotal === 0) {
    return `${top.name} was the top spending category, with no comparable spend the prior month.`;
  }
  const percent = ((top.amountMinor - previousTotal) / previousTotal) * 100;
  if (Math.abs(percent) < 5) {
    return `${top.name} was the top spending category, roughly flat vs. the prior month.`;
  }
  return percent > 0
    ? `${top.name} was the top spending category — up ${Math.round(percent)}% from last month.`
    : `${top.name} was the top spending category — down ${Math.round(Math.abs(percent))}% from last month.`;
}

function unnecessarySubscriptionInsight(payments: readonly RecurringPayment[]): string | null {
  const unnecessary = payments.filter(
    (payment) => payment.isSubscription && payment.isActive && payment.isNecessary === false,
  );
  if (unnecessary.length === 0) return null;
  const listed = unnecessary
    .slice(0, 2)
    .map((payment) => payment.name)
    .join(" and ");
  const more = unnecessary.length > 2 ? ` (+${unnecessary.length - 2} more)` : "";
  const verb =
    unnecessary.length === 1
      ? "is a non-essential subscription"
      : "are non-essential subscriptions";
  return `${listed}${more} ${verb} still active.`;
}

export function buildMonthlyReplay(input: ReplayInput): MonthlyReplay {
  const monthStart = startOfMonth(input.month ?? lastCompletedMonthStart(input.today));
  const period = monthPeriod(monthStart);
  const events = eventsInPeriod(input.events, period);

  const incomeEvents = events.filter((event) => INCOME_TYPES.has(event.type));
  const purchaseEvents = events.filter((event) => PURCHASE_TYPES.has(event.type));
  const investmentEvents = events.filter((event) => event.type === "investment");
  const billEvents = events.filter((event) => BILL_TYPES.has(event.type));

  const incomeMinor = incomeEvents.reduce((total, event) => total + event.amountMinor, 0);
  const purchasesMinor = purchaseEvents.reduce((total, event) => total + event.amountMinor, 0);
  const investedMinor = investmentEvents.reduce((total, event) => total + event.amountMinor, 0);
  const billsMinor = billEvents.reduce((total, event) => total + event.amountMinor, 0);

  const categoryName = (event: MoneyEvent): string =>
    (event.categoryId ? input.categoryNames?.get(event.categoryId) : undefined) ?? "Uncategorized";

  const previous = previousMonthPeriods(monthStart, 1)[0];
  const previousEvents = previous ? eventsInPeriod(input.events, previous) : [];
  const trailing = previousMonthPeriods(monthStart, 3).map((periodItem) => {
    const bucket = eventsInPeriod(input.events, periodItem);
    return bucket
      .filter((event) => PURCHASE_TYPES.has(event.type) || BILL_TYPES.has(event.type))
      .reduce((total, event) => total + event.amountMinor, 0);
  });

  const netWorthStart = historicalNetWorth(
    input.accounts,
    input.transactions,
    period.start,
    input.cardPayments,
  ).netWorthMinor;
  const netWorthEnd = historicalNetWorth(
    input.accounts,
    input.transactions,
    period.endExclusive,
    input.cardPayments,
  ).netWorthMinor;

  const insights = [
    spendPaceInsight(purchasesMinor + billsMinor, trailing),
    topCategoryInsight(purchaseEvents, previousEvents, categoryName),
    unnecessarySubscriptionInsight(input.recurringPayments),
  ].filter((insight): insight is string => insight !== null);

  return {
    monthStart,
    period,
    incomeMinor,
    purchasesMinor,
    investedMinor,
    billsMinor,
    savingsMinor: incomeMinor - purchasesMinor - billsMinor - investedMinor,
    incomeItems: [...incomeEvents]
      .sort((left, right) => right.amountMinor - left.amountMinor)
      .map((event) => ({
        name: event.note.length > 0 ? event.note : event.type,
        amountMinor: event.amountMinor,
      })),
    majorPurchases: [...purchaseEvents]
      .sort((left, right) => right.amountMinor - left.amountMinor)
      .map((event) => ({
        name: event.note.length > 0 ? event.note : event.type,
        amountMinor: event.amountMinor,
      })),
    investmentsByInstrument: groupAmounts(investmentEvents, (event) =>
      event.note.length > 0 ? event.note : "Investment",
    ),
    billsByType: groupAmounts(billEvents, (event) => BILL_LABELS[event.type] ?? "Other"),
    netWorthStartMinor: netWorthStart,
    netWorthEndMinor: netWorthEnd,
    netWorthChangeMinor: netWorthEnd - netWorthStart,
    insights,
    isAtLastCompletedMonth: monthStart >= lastCompletedMonthStart(input.today),
  };
}

/** Month-key helpers kept for route/query callers. */
export function replayMonthKey(date: LocalDateAlias): string {
  return monthKey(date);
}

export function previousReplayMonth(date: LocalDate): LocalDate {
  return addMonths(startOfMonth(date), -1);
}

export function nextReplayMonth(date: LocalDate): LocalDate {
  return addMonths(startOfMonth(date), 1);
}

export function lastDayOfReplayMonth(date: LocalDate): LocalDate {
  return addDays(addMonths(startOfMonth(date), 1), -1);
}
