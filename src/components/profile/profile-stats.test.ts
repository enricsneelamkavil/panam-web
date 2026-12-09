import { describe, expect, it } from "vitest";

import type { Transaction } from "@/domain/models/entities";
import { periodContains } from "@/domain/dates";
import { flowTotals } from "@/domain/services/aggregation";

import {
  elapsedDaysInPeriod,
  monthlySpending,
  profilePeriod,
  profilePeriodLabel,
  profilePeriodStats,
  roundDivInteger,
} from "./profile-stats";

let seq = 0;
function tx(partial: Partial<Transaction> & { localDate: string }): Transaction {
  seq += 1;
  return {
    id: `tx-${seq}`,
    createdAt: 0,
    updatedAt: 0,
    deviceId: "test",
    amountMinor: 0,
    occurredAt: 0,
    note: "",
    type: "expense",
    isSplit: false,
    isLendingRepayment: false,
    isCardPaymentSettlement: false,
    ...partial,
  };
}

const CALENDAR_2026 = { start: "2026-01-01", endExclusive: "2027-01-01" };
const FY_2026 = { start: "2026-04-01", endExclusive: "2027-04-01" };

describe("reporting periods", () => {
  it("calendar year runs January 1 through December 31; defaults to current calendar year", () => {
    expect(profilePeriod("calendar", "2026-12-10")).toEqual(CALENDAR_2026);
    expect(profilePeriod("calendar", "2026-01-01")).toEqual(CALENDAR_2026);
    expect(profilePeriod("calendar", "2026-12-31")).toEqual(CALENDAR_2026);
    expect(profilePeriod("calendar", "2027-01-01")).toEqual({
      start: "2027-01-01",
      endExclusive: "2028-01-01",
    });
  });

  it("Indian financial year runs April 1 through March 31; March 31 vs April 1 boundaries", () => {
    expect(profilePeriod("financial", "2026-03-31")).toEqual({
      start: "2025-04-01",
      endExclusive: "2026-04-01",
    });
    expect(profilePeriod("financial", "2026-04-01")).toEqual(FY_2026);
    expect(profilePeriod("financial", "2026-12-10")).toEqual(FY_2026);
    expect(profilePeriod("financial", "2027-03-31")).toEqual(FY_2026);
    expect(profilePeriod("financial", "2027-04-01")).toEqual({
      start: "2027-04-01",
      endExclusive: "2028-04-01",
    });
  });

  it("labels calendar year and FY 2026–27", () => {
    expect(profilePeriodLabel("calendar", CALENDAR_2026)).toBe("Calendar year 2026");
    expect(profilePeriodLabel("financial", FY_2026)).toBe("FY 2026–27");
    expect(profilePeriodLabel("financial", profilePeriod("financial", "2027-03-31"))).toBe(
      "FY 2026–27",
    );
  });

  it("handles December 31 / January 1 and leap-year dates", () => {
    expect(profilePeriod("calendar", "2026-12-31")).toEqual(CALENDAR_2026);
    expect(profilePeriod("calendar", "2027-01-01")).not.toEqual(CALENDAR_2026);
    expect(profilePeriod("calendar", "2024-02-29")).toEqual({
      start: "2024-01-01",
      endExclusive: "2025-01-01",
    });
    expect(profilePeriod("financial", "2024-02-29")).toEqual({
      start: "2023-04-01",
      endExclusive: "2024-04-01",
    });
    expect(profilePeriod("financial", "2024-03-31")).toEqual({
      start: "2023-04-01",
      endExclusive: "2024-04-01",
    });
    expect(profilePeriod("financial", "2024-04-01")).toEqual({
      start: "2024-04-01",
      endExclusive: "2025-04-01",
    });
  });
});

describe("elapsed days", () => {
  it("counts elapsed calendar days only; never future days in incomplete periods", () => {
    expect(elapsedDaysInPeriod(CALENDAR_2026, "2026-12-10")).toBe(344);
    expect(elapsedDaysInPeriod(CALENDAR_2026, "2026-01-01")).toBe(1);
    expect(elapsedDaysInPeriod(CALENDAR_2026, "2026-12-31")).toBe(365);
    expect(elapsedDaysInPeriod(CALENDAR_2026, "2027-01-01")).toBe(365); // period complete
    expect(elapsedDaysInPeriod(CALENDAR_2026, "2025-12-31")).toBe(0); // not started
    expect(elapsedDaysInPeriod(FY_2026, "2026-04-10")).toBe(10);
    expect(elapsedDaysInPeriod(FY_2026, "2026-12-10")).toBe(254);
    expect(elapsedDaysInPeriod(FY_2026, "2027-03-31")).toBe(365);
    expect(elapsedDaysInPeriod(FY_2026, "2027-04-01")).toBe(365);
  });

  it("leap years count February 29; zero denominators are safe", () => {
    expect(elapsedDaysInPeriod(profilePeriod("calendar", "2024-02-29"), "2024-12-31")).toBe(366);
    expect(elapsedDaysInPeriod(CALENDAR_2026, "2026-12-10")).toBeGreaterThan(0);
    expect(roundDivInteger(100, 0)).toBe(0);
    expect(roundDivInteger(0, 0)).toBe(0);
  });
});

describe("integer rounding", () => {
  it("round-half-up on integer paise; negatives round symmetrically", () => {
    expect(roundDivInteger(100, 4)).toBe(25);
    expect(roundDivInteger(101, 4)).toBe(25);
    expect(roundDivInteger(102, 4)).toBe(26); // half rounds up
    expect(roundDivInteger(103, 4)).toBe(26);
    expect(roundDivInteger(-102, 4)).toBe(-26);
    expect(roundDivInteger(-101, 4)).toBe(-25);
  });
});

describe("profilePeriodStats", () => {
  it("empty periods are safe; nothing is fabricated", () => {
    const stats = profilePeriodStats([], CALENDAR_2026, "2026-12-10");
    expect(stats).toEqual({
      totalSpendingMinor: 0,
      transactionCount: 0,
      spendingTransactionCount: 0,
      distinctTransactionDays: 0,
      topCategory: null,
      averageDailySpendingMinor: 0,
      elapsedDays: 344,
    });
    expect(monthlySpending([], CALENDAR_2026)).toHaveLength(12);
    expect(monthlySpending([], CALENDAR_2026).every((m) => m.amountMinor === 0)).toBe(true);
  });

  it("expenses and refunds: refunds reduce spending, not income; effective split amounts", () => {
    const transactions = [
      tx({ localDate: "2026-01-10", amountMinor: 10_000, type: "expense", categoryId: "c1" }),
      tx({ localDate: "2026-01-12", amountMinor: 2_500, type: "refund", categoryId: "c1" }),
      tx({ localDate: "2026-01-12", amountMinor: 5_000, type: "income", categoryId: "c1" }),
      tx({
        localDate: "2026-01-15",
        amountMinor: 9_999,
        type: "expense",
        isSplit: true,
        myPortionMinor: 3_000,
        categoryId: "c2",
      }),
    ];
    const stats = profilePeriodStats(transactions, CALENDAR_2026, "2026-12-10");
    // 10_000 - 2_500 + 3_000 ; income neither adds nor subtracts spending.
    expect(stats.totalSpendingMinor).toBe(10_500);
    expect(stats.transactionCount).toBe(4);
    expect(stats.spendingTransactionCount).toBe(2); // refunds/income are not spending transactions
    expect(stats.distinctTransactionDays).toBe(3);
    expect(stats.topCategory).toEqual({ categoryId: "c1", totalMinor: 7_500 });
  });

  it("spending-transaction count differs from total transaction count; distinct days, not app usage", () => {
    const transactions = [
      tx({ localDate: "2026-03-01", amountMinor: 100, type: "expense" }),
      tx({ localDate: "2026-03-01", amountMinor: 100, type: "expense" }),
      tx({ localDate: "2026-03-01", amountMinor: 100, type: "income" }),
      tx({ localDate: "2026-03-02", amountMinor: 100, type: "selfTransfer" }),
      tx({ localDate: "2026-03-03", amountMinor: 100, type: "refund" }),
    ];
    const stats = profilePeriodStats(transactions, CALENDAR_2026, "2026-12-10");
    expect(stats.transactionCount).toBe(5);
    expect(stats.spendingTransactionCount).toBe(2);
    expect(stats.distinctTransactionDays).toBe(3);
  });

  it("transfers, adjustments, lending/borrowing repayments, card settlements are excluded", () => {
    const base = { amountMinor: 50_000, categoryId: "c1" };
    const transactions = [
      tx({ ...base, localDate: "2026-05-01", type: "selfTransfer" }),
      tx({ ...base, localDate: "2026-05-02", type: "cashWithdrawal" }),
      tx({ ...base, localDate: "2026-05-03", type: "adjustment" }),
      tx({ ...base, localDate: "2026-05-04", type: "expense", isLendingRepayment: true }),
      tx({ ...base, localDate: "2026-05-05", type: "income", isLendingRepayment: true }),
      tx({ ...base, localDate: "2026-05-06", type: "expense", isCardPaymentSettlement: true }),
      tx({ ...base, localDate: "2026-05-07", type: "income", isCardPaymentSettlement: true }),
      // Lending/borrowing principal movements are not repayments; match the app's own
      // inclusion rules rather than inventing a stricter profile definition.
    ];
    const stats = profilePeriodStats(transactions, CALENDAR_2026, "2026-12-10");
    expect(stats.totalSpendingMinor).toBe(0);
    expect(stats.spendingTransactionCount).toBe(0);
    expect(stats.topCategory).toBeNull();
    expect(stats.transactionCount).toBe(7); // still recorded transactions
  });

  it("credit card purchases count; card settlements do not double-count", () => {
    const transactions = [
      tx({ localDate: "2026-06-01", amountMinor: 8_000, type: "expense", accountId: "card-1" }),
      tx({
        localDate: "2026-06-05",
        amountMinor: 8_000,
        type: "expense",
        accountId: "bank-1",
        toAccountId: "card-1",
        isCardPaymentSettlement: true,
      }),
    ];
    const stats = profilePeriodStats(transactions, CALENDAR_2026, "2026-12-10");
    expect(stats.totalSpendingMinor).toBe(8_000);
    expect(stats.spendingTransactionCount).toBe(1);
  });

  it("investments and other specialised types follow existing inclusion rules", () => {
    const transactions = [
      tx({ localDate: "2026-07-01", amountMinor: 100_000, type: "adjustment" }),
      tx({ localDate: "2026-07-02", amountMinor: 100_000, type: "income", categoryId: "x" }),
      tx({ localDate: "2026-07-03", amountMinor: 100_000, type: "dividend" }),
      tx({ localDate: "2026-07-04", amountMinor: 100_000, type: "interest" }),
      tx({ localDate: "2026-07-05", amountMinor: 100_000, type: "taxAndFee", categoryId: "x" }),
    ];
    const stats = profilePeriodStats(transactions, CALENDAR_2026, "2026-12-10");
    expect(stats.totalSpendingMinor).toBe(100_000); // only taxAndFee is expense-like
  });

  it("period boundaries: only dates inside [start, endExclusive); no future scheduled payments", () => {
    const transactions = [
      tx({ localDate: "2025-12-31", amountMinor: 99_999 }),
      tx({ localDate: "2026-01-01", amountMinor: 1_000 }),
      tx({ localDate: "2026-12-31", amountMinor: 2_000 }),
      tx({ localDate: "2027-01-01", amountMinor: 99_999 }),
    ];
    const stats = profilePeriodStats(transactions, CALENDAR_2026, "2026-12-10");
    expect(stats.totalSpendingMinor).toBe(3_000);
    expect(stats.transactionCount).toBe(2);
  });

  it("average daily spending uses elapsed calendar days; year-to-date for incomplete periods", () => {
    const transactions = [tx({ localDate: "2026-01-10", amountMinor: 34_400 })];
    const stats = profilePeriodStats(transactions, CALENDAR_2026, "2026-12-10");
    expect(stats.elapsedDays).toBe(344);
    expect(stats.averageDailySpendingMinor).toBe(100); // 34_400 paise / 344 elapsed days
  });

  it("average daily uses full period length for completed periods; zero-safe", () => {
    const transactions = [tx({ localDate: "2026-02-01", amountMinor: 36_500 })];
    const stats = profilePeriodStats(transactions, CALENDAR_2026, "2027-01-01");
    expect(stats.elapsedDays).toBe(365);
    expect(stats.averageDailySpendingMinor).toBe(100);
    expect(profilePeriodStats([], CALENDAR_2026, "2026-12-10").averageDailySpendingMinor).toBe(0);
  });

  it("top spending category selection; uncategorized; unavailable categories; negative/no positive totals", () => {
    const transactions = [
      tx({ localDate: "2026-01-01", amountMinor: 5_000, categoryId: "a" }),
      tx({ localDate: "2026-01-02", amountMinor: 9_000, categoryId: "b" }),
      tx({ localDate: "2026-01-03", amountMinor: 1_000, type: "refund", categoryId: "b" }),
      tx({ localDate: "2026-01-04", amountMinor: 4_000 }), // uncategorized
      tx({ localDate: "2026-01-05", amountMinor: 1_000, type: "refund", categoryId: "ghost" }),
    ];
    const stats = profilePeriodStats(transactions, CALENDAR_2026, "2026-12-10");
    expect(stats.topCategory).toEqual({ categoryId: "b", totalMinor: 8_000 });

    const uncategorizedTop = profilePeriodStats(
      [tx({ localDate: "2026-01-01", amountMinor: 9_000 })],
      CALENDAR_2026,
      "2026-12-10",
    );
    expect(uncategorizedTop.topCategory).toEqual({ categoryId: null, totalMinor: 9_000 });

    const refundOnly = profilePeriodStats(
      [tx({ localDate: "2026-01-01", amountMinor: 9_000, type: "refund", categoryId: "a" })],
      CALENDAR_2026,
      "2026-12-10",
    );
    expect(refundOnly.totalSpendingMinor).toBe(-9_000);
    expect(refundOnly.topCategory).toBeNull(); // no positive category spending
  });

  it("reconciles with existing Analyse calculations for equivalent period + inclusion rules", () => {
    const transactions = [
      tx({ localDate: "2026-01-05", amountMinor: 12_345, categoryId: "a", type: "expense" }),
      tx({
        localDate: "2026-01-05",
        amountMinor: 4_999,
        categoryId: "a",
        type: "expense",
        isSplit: true,
        myPortionMinor: 1_111,
      }),
      tx({ localDate: "2026-02-14", amountMinor: 3_333, categoryId: "b", type: "taxAndFee" }),
      tx({ localDate: "2026-02-14", amountMinor: 777, categoryId: "b", type: "refund" }),
      tx({
        localDate: "2026-03-30",
        amountMinor: 5_555,
        type: "expense",
        isCardPaymentSettlement: true,
      }),
      tx({ localDate: "2026-04-01", amountMinor: 6_666, type: "expense", categoryId: "a" }), // FY but not calendar Q1
    ];
    // Analyse-style scoping + flowTotals for the same period + inclusion rules.
    const analyseInPeriod = transactions.filter(
      (t) => t.localDate >= CALENDAR_2026.start && t.localDate < CALENDAR_2026.endExclusive,
    );
    // Narrow to Q1 calendar for an equivalent shared-period comparison.
    const period = { start: "2026-01-01", endExclusive: "2026-04-01" };
    const scoped = transactions.filter((t) => periodContains(period, t.localDate));
    void analyseInPeriod;
    expect(profilePeriodStats(transactions, period, "2026-12-10").totalSpendingMinor).toBe(
      flowTotals(scoped, period).netExpenseMinor,
    );
    // Monthly visualization reconciles to the annual total.
    const monthly = monthlySpending(transactions, period).reduce(
      (sum, m) => sum + m.amountMinor,
      0,
    );
    expect(monthly).toBe(flowTotals(scoped, period).netExpenseMinor);
  });

  it("applies the selected reporting period consistently across statistics", () => {
    const transactions = [
      tx({ localDate: "2026-03-31", amountMinor: 1_000, categoryId: "a" }),
      tx({ localDate: "2026-04-01", amountMinor: 2_000, categoryId: "a" }),
      tx({ localDate: "2026-12-31", amountMinor: 4_000, categoryId: "b" }),
      tx({ localDate: "2027-01-01", amountMinor: 8_000, categoryId: "b" }),
      tx({ localDate: "2027-03-31", amountMinor: 16_000, categoryId: "a" }),
    ];
    const fy = profilePeriodStats(transactions, FY_2026, "2026-12-10");
    expect(fy.totalSpendingMinor).toBe(30_000); // Apr 1 2026; Dec 31 2026; Jan 1 + Mar 31 2027
  });
});
