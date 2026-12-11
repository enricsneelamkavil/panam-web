import { describe, expect, it } from "vitest";

import {
  balanceHistory,
  burnMetrics,
  categoryTotals,
  creditCardDue,
  cumulativeSpendThisMonthVsLastMonth,
  dailySpend,
  historicalAccountBalance,
  historicalNetWorth,
  monthlyIncomeExpense,
  netWorthBreakdown,
  paymentMethodBreakdown,
  sevenDayChange,
  totalNonCardBalance,
  uncategorizedTotal,
  flowTotals,
} from "./aggregation";
import { account, cardPayment, category, transaction } from "../testing/factories";

describe("flowTotals", () => {
  it("excludes transfers, adjustments, lending repayments and card settlements", () => {
    const totals = flowTotals([
      transaction({ type: "income", amountMinor: 5_000 }),
      transaction({ type: "expense", amountMinor: 2_000 }),
      transaction({ type: "taxAndFee", amountMinor: 500 }),
      transaction({ type: "refund", amountMinor: 300 }),
      transaction({ type: "selfTransfer", amountMinor: 9_000 }),
      transaction({ type: "cashWithdrawal", amountMinor: 9_000 }),
      transaction({ type: "adjustment", amountMinor: 9_000 }),
      transaction({ type: "expense", amountMinor: 9_000, isLendingRepayment: true }),
      transaction({ type: "expense", amountMinor: 9_000, isCardPaymentSettlement: true }),
    ]);
    expect(totals).toEqual({
      incomeMinor: 5_000,
      grossExpenseMinor: 2_500,
      refundMinor: 300,
      netExpenseMinor: 2_200,
    });
  });

  it("counts only the user's share of a split", () => {
    const totals = flowTotals([
      transaction({ type: "expense", amountMinor: 100_000, isSplit: true, myPortionMinor: 40_000 }),
    ]);
    expect(totals.grossExpenseMinor).toBe(40_000);
  });

  it("restricts to a period", () => {
    const totals = flowTotals(
      [
        transaction({ type: "expense", amountMinor: 100, localDate: "2026-11-30" }),
        transaction({ type: "expense", amountMinor: 200, localDate: "2026-12-01" }),
      ],
      { start: "2026-12-01", endExclusive: "2027-01-01" },
    );
    expect(totals.grossExpenseMinor).toBe(200);
  });

  it("preserves a one-paise negative net when refunds exceed categorized spend", () => {
    const food = category({ id: "food" });
    const transactions = [
      transaction({ type: "expense", amountMinor: 100, categoryId: food.id }),
      transaction({ type: "refund", amountMinor: 101, categoryId: food.id }),
    ];

    expect(flowTotals(transactions)).toEqual({
      incomeMinor: 0,
      grossExpenseMinor: 100,
      refundMinor: 101,
      netExpenseMinor: -1,
    });
    expect(categoryTotals(transactions)).toEqual([{ categoryId: food.id, totalMinor: -1 }]);
  });
});

describe("category totals", () => {
  it("nets refunds per category and keeps the sum equal to net expense", () => {
    const food = category({ id: "food" });
    const fuel = category({ id: "fuel" });
    const transactions = [
      transaction({ type: "expense", amountMinor: 10_000, categoryId: food.id }),
      transaction({ type: "expense", amountMinor: 2_500, categoryId: fuel.id }),
      transaction({ type: "refund", amountMinor: 4_000, categoryId: food.id }),
      transaction({ type: "expense", amountMinor: 1_000 }),
      transaction({ type: "refund", amountMinor: 200 }),
    ];
    const totals = categoryTotals(transactions);
    expect(totals.find((entry) => entry.categoryId === food.id)?.totalMinor).toBe(6_000);
    expect(totals.find((entry) => entry.categoryId === fuel.id)?.totalMinor).toBe(2_500);
    expect(uncategorizedTotal(transactions)).toBe(800);
    expect(totals.reduce((sum, entry) => sum + entry.totalMinor, 0)).toBe(
      flowTotals(transactions).netExpenseMinor,
    );
  });

  it("uses the split share for category spend", () => {
    const food = category();
    expect(
      categoryTotals([
        transaction({
          type: "expense",
          amountMinor: 100_000,
          categoryId: food.id,
          isSplit: true,
          myPortionMinor: 25_000,
        }),
      ])[0]?.totalMinor,
    ).toBe(25_000);
  });
});

describe("net worth (D-08)", () => {
  it("subtracts card debt and reports available balance separately", () => {
    const accounts = [
      account({ type: "bank", balanceMinor: 100_000 }),
      account({ type: "cash", balanceMinor: 20_000 }),
      account({ type: "wallet", balanceMinor: 5_000 }),
      account({ type: "creditCard", balanceMinor: 30_000 }),
    ];
    expect(netWorthBreakdown(accounts)).toEqual({
      availableMinor: 125_000,
      cardOutstandingMinor: 30_000,
      netWorthMinor: 95_000,
    });
    expect(totalNonCardBalance(accounts)).toBe(125_000);
    expect(creditCardDue(accounts)).toBe(30_000);
  });
});

describe("historical reconstruction (G-13 fix)", () => {
  it("reverses a bank expense correctly", () => {
    const current = account({ type: "bank", balanceMinor: 800 });
    const expense = transaction({
      type: "expense",
      amountMinor: 200,
      accountId: current.id,
      localDate: "2026-12-05",
    });
    expect(historicalAccountBalance(current, [expense], "2026-12-01")).toBe(1_000);
  });

  it("reverses card debt growth correctly", () => {
    const current = account({ type: "creditCard", balanceMinor: 300 });
    const expense = transaction({
      type: "expense",
      amountMinor: 200,
      accountId: current.id,
      localDate: "2026-12-05",
    });
    expect(historicalAccountBalance(current, [expense], "2026-12-01")).toBe(100);
  });

  it("reverses both transfer legs", () => {
    const bank = account({ type: "bank", balanceMinor: 900 });
    const wallet = account({ type: "wallet", balanceMinor: 100 });
    const transfer = transaction({
      type: "selfTransfer",
      amountMinor: 100,
      accountId: bank.id,
      toAccountId: wallet.id,
      localDate: "2026-12-05",
    });
    expect(historicalAccountBalance(bank, [transfer], "2026-12-01")).toBe(1_000);
    expect(historicalAccountBalance(wallet, [transfer], "2026-12-01")).toBe(0);
  });

  it("reverses the direct card mutation made by a card payment", () => {
    const card = account({ type: "creditCard", balanceMinor: 400 });
    const payment = cardPayment({ cardId: card.id, amountMinor: 100, date: "2026-12-05" });
    expect(historicalAccountBalance(card, [], "2026-12-01", [payment])).toBe(500);
  });

  it("computes net worth at a date with cards subtracted", () => {
    const bank = account({ type: "bank", balanceMinor: 900 });
    const card = account({ type: "creditCard", balanceMinor: 400 });
    const transactions = [
      transaction({
        type: "expense",
        amountMinor: 100,
        accountId: bank.id,
        localDate: "2026-12-05",
      }),
      transaction({
        type: "expense",
        amountMinor: 100,
        accountId: card.id,
        localDate: "2026-12-05",
      }),
    ];
    expect(historicalNetWorth([bank, card], transactions, "2026-12-01")).toEqual({
      availableMinor: 1_000,
      cardOutstandingMinor: 300,
      netWorthMinor: 700,
    });
  });

  it("points the seven-day change in the correct direction", () => {
    const bank = account({ type: "bank", balanceMinor: 800 });
    const expense = transaction({
      type: "expense",
      amountMinor: 200,
      accountId: bank.id,
      localDate: "2026-12-05",
    });
    const change = sevenDayChange([bank], [expense], "2026-12-08");
    expect(change.pastMinor).toBe(1_000);
    expect(change.currentMinor).toBe(800);
    expect(change.changePercent).toBeCloseTo(-20);
  });

  it("returns no percentage when the past balance is zero", () => {
    const bank = account({ type: "bank", balanceMinor: 0 });
    expect(sevenDayChange([bank], [], "2026-12-08").changePercent).toBeNull();
  });

  it("samples history and always ends at today", () => {
    const bank = account({ type: "bank", balanceMinor: 800 });
    const points = balanceHistory([bank], [], [], "2026-12-01", "2026-12-08", 7);
    expect(points.map((point) => point.date)).toEqual(["2026-12-01", "2026-12-08"]);
    expect(points[1]?.netWorthMinor).toBe(800);
  });
});

describe("burn metrics", () => {
  it("uses effective split amounts and includes wallets in liquid cash", () => {
    const accounts = [
      account({ type: "bank", balanceMinor: 100_000 }),
      account({ type: "cash", balanceMinor: 50_000 }),
      account({ type: "wallet", balanceMinor: 30_000 }),
      account({ type: "creditCard", balanceMinor: 40_000 }),
    ];
    const transactions = [
      transaction({ type: "income", amountMinor: 500_000, localDate: "2026-12-02" }),
      transaction({ type: "expense", amountMinor: 10_000, localDate: "2026-12-03" }),
      transaction({
        type: "expense",
        amountMinor: 10_000,
        localDate: "2026-12-04",
        isSplit: true,
        myPortionMinor: 4_000,
      }),
      transaction({ type: "refund", amountMinor: 1_000, localDate: "2026-12-05" }),
      transaction({ type: "taxAndFee", amountMinor: 500, localDate: "2026-12-05" }),
    ];
    const metrics = burnMetrics(accounts, transactions, "2026-12-08", 2_000);
    expect(metrics.liquidCashMinor).toBe(180_000);
    expect(metrics.monthlyBurnMinor).toBe(13_500);
    expect(metrics.monthlyIncomeMinor).toBe(500_000);
    expect(metrics.savingsRate).toBeCloseTo((500_000 - 13_500) / 500_000);
    expect(metrics.safeToSpendMinor).toBe(178_000);
    expect(metrics.projectedMonthSpendMinor).toBe(52_313);
    expect(metrics.risk).toBe("unknown");
  });

  it("classifies risk against the trailing average", () => {
    const accounts = [account({ type: "bank", balanceMinor: 0 })];
    const transactions = [
      transaction({ type: "expense", amountMinor: 10_000, localDate: "2026-11-10" }),
      transaction({ type: "expense", amountMinor: 10_000, localDate: "2026-10-10" }),
      transaction({ type: "expense", amountMinor: 10_000, localDate: "2026-09-10" }),
      transaction({ type: "expense", amountMinor: 10_000, localDate: "2026-12-01" }),
    ];
    const metrics = burnMetrics(accounts, transactions, "2026-12-02", 0);
    expect(metrics.trailingThreeMonthAverageMinor).toBe(10_000);
    expect(metrics.projectedMonthSpendMinor).toBe(155_000);
    expect(metrics.risk).toBe("high");
  });
});

describe("payment method totals", () => {
  it("uses split shares, groups missing methods and excludes non-spend records", () => {
    const result = paymentMethodBreakdown([
      transaction({
        paymentMethod: "upi",
        amountMinor: 1_001,
        isSplit: true,
        myPortionMinor: 1,
      }),
      transaction({ paymentMethod: "upi", type: "taxAndFee", amountMinor: 2 }),
      transaction({ paymentMethod: "cash", amountMinor: 3 }),
      transaction({ amountMinor: 2 }),
      transaction({ paymentMethod: "upi", type: "refund", amountMinor: 999 }),
      transaction({ paymentMethod: "upi", type: "income", amountMinor: 999 }),
      transaction({ paymentMethod: "upi", type: "selfTransfer", amountMinor: 999 }),
      transaction({ paymentMethod: "upi", amountMinor: 999, isLendingRepayment: true }),
      transaction({ paymentMethod: "upi", amountMinor: 999, isCardPaymentSettlement: true }),
    ]);

    expect(result).toEqual([
      { name: "cash", amountMinor: 3 },
      { name: "upi", amountMinor: 3 },
      { name: "other", amountMinor: 2 },
    ]);
  });
});

describe("daily and monthly series", () => {
  it("nets refunds into the daily spend map", () => {
    const result = dailySpend(
      [
        transaction({ type: "expense", amountMinor: 100, localDate: "2026-12-01" }),
        transaction({ type: "expense", amountMinor: 100, localDate: "2026-12-01" }),
        transaction({ type: "refund", amountMinor: 50, localDate: "2026-12-01" }),
        transaction({ type: "expense", amountMinor: 999, localDate: "2026-11-30" }),
      ],
      { start: "2026-12-01", endExclusive: "2027-01-01" },
    );
    expect(result.get("2026-12-01")).toBe(150);
    expect(result.has("2026-11-30")).toBe(false);
  });

  it("keeps cumulative comparison aligned when the previous month is shorter", () => {
    const result = cumulativeSpendThisMonthVsLastMonth(
      [
        transaction({ amountMinor: 100, localDate: "2026-03-01" }),
        transaction({ amountMinor: 1, localDate: "2026-03-30" }),
        transaction({ amountMinor: 25, localDate: "2026-02-27" }),
        transaction({ amountMinor: 50, localDate: "2026-02-28" }),
      ],
      "2026-03-30",
    );

    expect(result).toHaveLength(30);
    expect(result.filter(({ day }) => [1, 28, 29, 30].includes(day))).toEqual([
      { day: 1, currentMinor: 100, previousMinor: 0 },
      { day: 28, currentMinor: 100, previousMinor: 75 },
      { day: 29, currentMinor: 100, previousMinor: 75 },
      { day: 30, currentMinor: 101, previousMinor: 75 },
    ]);
  });

  it("buckets income and expense by month", () => {
    const buckets = monthlyIncomeExpense(
      [
        transaction({ type: "income", amountMinor: 100, localDate: "2026-11-02" }),
        transaction({ type: "expense", amountMinor: 40, localDate: "2026-11-03" }),
        transaction({ type: "expense", amountMinor: 10, localDate: "2026-12-01" }),
      ],
      "2026-11-01",
      "2026-12-01",
    );
    expect(buckets).toEqual([
      { month: "2026-11-01", incomeMinor: 100, expenseMinor: 40 },
      { month: "2026-12-01", incomeMinor: 0, expenseMinor: 10 },
    ]);
  });
});
