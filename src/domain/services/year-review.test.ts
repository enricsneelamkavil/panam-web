/**
 * Year Review financial summary tests — synthetic data only.
 */

import { describe, expect, it } from "vitest";
import type { Transaction } from "@/domain/models/entities";
import { transaction } from "@/domain/testing/factories";
import { yearPeriod, yearReview } from "./year-review";

function tx(overrides: {
  localDate: string;
  type: "income" | "expense" | "refund" | "selfTransfer" | "cashWithdrawal";
  amountMinor: number;
  isSplit?: boolean;
  myPortionMinor?: number;
  isLendingRepayment?: boolean;
  isCardPaymentSettlement?: boolean;
  categoryId?: string;
  merchantName?: string;
  investmentPurchase?: { investmentId: string; lotId: string };
  investmentDisposal?: { investmentId: string; disposalId: string };
}): Transaction {
  const base: Partial<Transaction> = {
    localDate: overrides.localDate,
    type: overrides.type,
    amountMinor: overrides.amountMinor,
    isSplit: overrides.isSplit ?? false,
    isLendingRepayment: overrides.isLendingRepayment ?? false,
    isCardPaymentSettlement: overrides.isCardPaymentSettlement ?? false,
  };
  if (overrides.myPortionMinor !== undefined) {
    base.myPortionMinor = overrides.myPortionMinor;
  }
  if (overrides.categoryId !== undefined) {
    base.categoryId = overrides.categoryId;
  }
  if (overrides.merchantName !== undefined) {
    base.merchantName = overrides.merchantName;
  }
  if (overrides.investmentPurchase !== undefined) {
    base.investmentPurchase = overrides.investmentPurchase;
  }
  if (overrides.investmentDisposal !== undefined) {
    base.investmentDisposal = overrides.investmentDisposal;
  }
  return transaction(base);
}

const today2026 = "2026-07-15";

describe("yearPeriod", () => {
  it("calendar year boundaries", () => {
    const p = yearPeriod("calendar", 2026);
    expect(p.label).toBe("Calendar year 2026");
    expect(p.start).toBe("2026-01-01");
    expect(p.endExclusive).toBe("2027-01-01");
  });

  it("financial year boundaries (April 1 – March 31)", () => {
    const p = yearPeriod("financial", 2025);
    expect(p.label).toBe("FY 2025–26");
    expect(p.start).toBe("2025-04-01");
    expect(p.endExclusive).toBe("2026-04-01");
  });

  it("financial year turns over at April 1", () => {
    const prev = yearPeriod("financial", 2024);
    const curr = yearPeriod("financial", 2025);
    expect(prev.endExclusive).toBe(curr.start);
  });
});

describe("yearReview — calendar year boundaries", () => {
  const period = yearPeriod("calendar", 2026);

  it("includes Jan 1 and Dec 31, excludes adjacent years", () => {
    const transactions = [
      tx({ localDate: "2025-12-31", type: "expense", amountMinor: 1_000 }),
      tx({ localDate: "2026-01-01", type: "expense", amountMinor: 2_000 }),
      tx({ localDate: "2026-12-31", type: "expense", amountMinor: 3_000 }),
      tx({ localDate: "2027-01-01", type: "expense", amountMinor: 4_000 }),
    ];
    const summary = yearReview(transactions, period, "2027-01-02");
    expect(summary.flow.grossExpenseMinor).toBe(5_000); // 2000 + 3000
  });
});

describe("yearReview — financial year boundaries", () => {
  const period = yearPeriod("financial", 2025); // 2025-04-01 .. 2026-04-01

  it("includes Apr 1 and Mar 31, excludes adjacent FY", () => {
    const transactions = [
      tx({ localDate: "2025-03-31", type: "expense", amountMinor: 1_000 }), // prev FY
      tx({ localDate: "2025-04-01", type: "expense", amountMinor: 2_000 }),
      tx({ localDate: "2026-03-31", type: "expense", amountMinor: 3_000 }),
      tx({ localDate: "2026-04-01", type: "expense", amountMinor: 4_000 }), // next FY
    ];
    const summary = yearReview(transactions, period, "2026-04-02");
    expect(summary.flow.grossExpenseMinor).toBe(5_000); // 2000 + 3000
  });
});

describe("yearReview — leap year", () => {
  it("Feb 29 2024 is inside calendar 2024 and FY 2023–24", () => {
    const cal = yearPeriod("calendar", 2024);
    const fy = yearPeriod("financial", 2023); // 2023-04-01 .. 2024-04-01
    const t = tx({ localDate: "2024-02-29", type: "expense", amountMinor: 1_000 });
    expect(yearReview([t], cal, "2025-01-01").flow.grossExpenseMinor).toBe(1_000);
    expect(yearReview([t], fy, "2025-01-01").flow.grossExpenseMinor).toBe(1_000);
  });
});

describe("yearReview — incomplete periods and future dates", () => {
  const period = yearPeriod("calendar", 2026);

  it("flags the current year as incomplete and excludes future-dated transactions", () => {
    const transactions = [
      tx({ localDate: "2026-01-10", type: "expense", amountMinor: 1_000 }),
      tx({ localDate: "2026-08-01", type: "expense", amountMinor: 2_000 }), // after today 2026-07-15
      tx({ localDate: "2026-12-31", type: "expense", amountMinor: 3_000 }), // future
    ];
    const summary = yearReview(transactions, period, today2026);
    expect(summary.isPeriodComplete).toBe(false);
    expect(summary.futureDatedTransactionCount).toBe(2);
    expect(summary.flow.grossExpenseMinor).toBe(1_000); // only Jan 10
  });

  it("marks a historical year complete with no future-dated transactions", () => {
    const transactions = [
      tx({ localDate: "2025-06-01", type: "expense", amountMinor: 1_000 }),
    ];
    const summary = yearReview(transactions, yearPeriod("calendar", 2025), "2026-01-01");
    expect(summary.isPeriodComplete).toBe(true);
    expect(summary.futureDatedTransactionCount).toBe(0);
  });

  it("distinguishes period boundaries from the effective cutoff", () => {
    // Period is full calendar 2026 but cutoff is 2026-07-15.
    const transactions = [
      tx({ localDate: "2026-01-10", type: "income", amountMinor: 10_000 }),
      tx({ localDate: "2026-08-01", type: "income", amountMinor: 10_000 }),
    ];
    const summary = yearReview(transactions, period, today2026);
    expect(summary.flow.incomeMinor).toBe(10_000); // actual-to-date only
    expect(summary.period.endExclusive).toBe("2027-01-01"); // boundary unchanged
    expect(summary.effectiveCutoff).toBe(today2026);
  });

  it("entirely future period is empty, incomplete, and discloses future-dated records", () => {
    // today (2025-07-15) is before the calendar-2026 period.
    const transactions = [
      tx({ localDate: "2026-03-01", type: "expense", amountMinor: 1_000 }),
      tx({ localDate: "2026-06-01", type: "income", amountMinor: 2_000 }),
    ];
    const summary = yearReview(transactions, yearPeriod("calendar", 2026), "2025-07-15");
    expect(summary.isPeriodComplete).toBe(false);
    expect(summary.futureDatedTransactionCount).toBe(2);
    expect(summary.flow.incomeMinor).toBe(0);
    expect(summary.flow.grossExpenseMinor).toBe(0);
    expect(summary.netCashFlowMinor).toBe(0);
    expect(summary.surplusRate).toBeNull();
    expect(summary.highestSpendingMonth).toBeNull();
    expect(summary.topSpendingCategory).toBeNull();
    expect(summary.topMerchants).toEqual([]);
    expect(summary.monthly).toHaveLength(12);
    expect(summary.monthly.every((m) => m.incomeMinor === 0 && m.expenseMinor === 0)).toBe(true);
  });
});

describe("yearReview — empty and zero cases", () => {
  const period = yearPeriod("calendar", 2026);

  it("empty period returns zeros and nulls", () => {
    const summary = yearReview([], period, today2026);
    expect(summary.flow.incomeMinor).toBe(0);
    expect(summary.flow.grossExpenseMinor).toBe(0);
    expect(summary.flow.netExpenseMinor).toBe(0);
    expect(summary.netCashFlowMinor).toBe(0);
    expect(summary.surplusRate).toBeNull();
    expect(summary.highestSpendingMonth).toBeNull();
    expect(summary.topSpendingCategory).toBeNull();
    expect(summary.topMerchants).toEqual([]);
    expect(summary.uncategorizedMinor).toBe(0);
    expect(summary.monthly).toHaveLength(12);
    expect(summary.monthly.every((m) => m.incomeMinor === 0 && m.expenseMinor === 0)).toBe(true);
  });

  it("zero income yields null surplus rate even with expenses", () => {
    const transactions = [
      tx({ localDate: "2026-03-01", type: "expense", amountMinor: 5_000 }),
    ];
    const summary = yearReview(transactions, period, today2026);
    expect(summary.flow.incomeMinor).toBe(0);
    expect(summary.surplusRate).toBeNull();
    expect(summary.netCashFlowMinor).toBe(-5_000);
  });
});

describe("yearReview — net cash flow and surplus rate", () => {
  const period = yearPeriod("calendar", 2026);

  it("positive net cash flow with surplus rate", () => {
    const transactions = [
      tx({ localDate: "2026-02-01", type: "income", amountMinor: 120_000 }),
      tx({ localDate: "2026-03-01", type: "expense", amountMinor: 70_000 }),
      tx({ localDate: "2026-04-01", type: "refund", amountMinor: 5_000 }),
    ];
    const summary = yearReview(transactions, period, today2026);
    expect(summary.flow.incomeMinor).toBe(120_000);
    expect(summary.flow.grossExpenseMinor).toBe(70_000);
    expect(summary.flow.refundMinor).toBe(5_000);
    expect(summary.flow.netExpenseMinor).toBe(65_000); // 70000 - 5000
    expect(summary.netCashFlowMinor).toBe(55_000); // 120000 - 65000
    expect(summary.surplusRate).toBeCloseTo(55_000 / 120_000);
  });

  it("negative net cash flow when spending exceeds income", () => {
    const transactions = [
      tx({ localDate: "2026-02-01", type: "income", amountMinor: 10_000 }),
      tx({ localDate: "2026-03-01", type: "expense", amountMinor: 40_000 }),
    ];
    const summary = yearReview(transactions, period, today2026);
    expect(summary.netCashFlowMinor).toBe(-30_000);
    expect(summary.surplusRate).toBeCloseTo(-30_000 / 10_000);
  });

  it("refund-heavy year yields negative net expense without clamping", () => {
    const transactions = [
      tx({ localDate: "2026-02-01", type: "income", amountMinor: 10_000 }),
      tx({ localDate: "2026-03-01", type: "expense", amountMinor: 4_000 }),
      tx({ localDate: "2026-04-01", type: "refund", amountMinor: 9_000 }),
    ];
    const summary = yearReview(transactions, period, today2026);
    expect(summary.flow.grossExpenseMinor).toBe(4_000);
    expect(summary.flow.refundMinor).toBe(9_000);
    expect(summary.flow.netExpenseMinor).toBe(-5_000); // 4000 - 9000, negative, not clamped
    expect(summary.netCashFlowMinor).toBe(15_000); // 10000 - (-5000)
    expect(summary.surplusRate).toBeCloseTo(15_000 / 10_000);
  });
});

describe("yearReview — monthly and annual reconciliation", () => {
  const period = yearPeriod("calendar", 2026);

  it("sum of monthly buckets equals annual totals", () => {
    const transactions = [
      tx({ localDate: "2026-01-10", type: "income", amountMinor: 10_000 }),
      tx({ localDate: "2026-01-20", type: "expense", amountMinor: 4_000 }),
      tx({ localDate: "2026-02-10", type: "income", amountMinor: 20_000 }),
      tx({ localDate: "2026-02-20", type: "expense", amountMinor: 8_000 }),
      tx({ localDate: "2026-06-01", type: "refund", amountMinor: 1_000 }),
    ];
    const summary = yearReview(transactions, period, today2026);
    const annualIncome = summary.monthly.reduce((s, m) => s + m.incomeMinor, 0);
    const annualExpense = summary.monthly.reduce((s, m) => s + m.expenseMinor, 0);
    expect(annualIncome).toBe(summary.flow.incomeMinor); // 30000
    expect(annualExpense).toBe(summary.flow.netExpenseMinor); // (4000+8000) - 1000 = 11000
  });

  it("highest spending month is the max expense bucket", () => {
    const transactions = [
      tx({ localDate: "2026-01-10", type: "expense", amountMinor: 4_000 }),
      tx({ localDate: "2026-02-10", type: "expense", amountMinor: 9_000 }),
      tx({ localDate: "2026-03-10", type: "expense", amountMinor: 6_000 }),
    ];
    const summary = yearReview(transactions, period, today2026);
    expect(summary.highestSpendingMonth).toEqual({
      month: "2026-02-01",
      amountMinor: 9_000,
    });
  });
});

describe("yearReview — category and uncategorized reconciliation", () => {
  const period = yearPeriod("calendar", 2026);
  const catA = "cat-a";
  const catB = "cat-b";

  it("category totals plus uncategorized equal net expense", () => {
    const transactions = [
      tx({ localDate: "2026-01-10", type: "expense", amountMinor: 4_000, categoryId: catA }),
      tx({ localDate: "2026-01-11", type: "expense", amountMinor: 6_000, categoryId: catB }),
      tx({ localDate: "2026-01-12", type: "expense", amountMinor: 3_000 }), // uncategorized
      tx({ localDate: "2026-01-13", type: "refund", amountMinor: 1_000, categoryId: catA }),
    ];
    const summary = yearReview(transactions, period, today2026);
    const categorySum = summary.categories.reduce((s, c) => s + c.totalMinor, 0);
    expect(categorySum).toBe(summary.flow.netExpenseMinor); // (4000-1000)+6000+3000 = 12000
    expect(summary.uncategorizedMinor).toBe(3_000);
    expect(summary.topSpendingCategory).toEqual({ categoryId: catB, totalMinor: 6_000 });
  });

  it("refund nets against its category, not income", () => {
    const transactions = [
      tx({ localDate: "2026-01-10", type: "expense", amountMinor: 5_000, categoryId: catA }),
      tx({ localDate: "2026-01-11", type: "refund", amountMinor: 2_000, categoryId: catA }),
    ];
    const summary = yearReview(transactions, period, today2026);
    expect(summary.flow.incomeMinor).toBe(0);
    expect(summary.flow.grossExpenseMinor).toBe(5_000);
    expect(summary.flow.netExpenseMinor).toBe(3_000);
    const cat = summary.categories.find((c) => c.categoryId === catA);
    expect(cat?.totalMinor).toBe(3_000);
  });
});

describe("yearReview — exclusions (YR7 guard)", () => {
  const period = yearPeriod("calendar", 2026);

  it("excludes transfers and cash withdrawals from flow", () => {
    const transactions = [
      tx({ localDate: "2026-01-10", type: "selfTransfer", amountMinor: 50_000 }),
      tx({ localDate: "2026-01-11", type: "cashWithdrawal", amountMinor: 20_000 }),
      tx({ localDate: "2026-01-12", type: "expense", amountMinor: 5_000 }),
    ];
    const summary = yearReview(transactions, period, today2026);
    expect(summary.flow.grossExpenseMinor).toBe(5_000);
    expect(summary.flow.incomeMinor).toBe(0);
  });

  it("excludes card payment settlements and lending repayments from flow", () => {
    const transactions = [
      tx({
        localDate: "2026-01-10",
        type: "expense",
        amountMinor: 30_000,
        isCardPaymentSettlement: true,
      }),
      tx({
        localDate: "2026-01-11",
        type: "expense",
        amountMinor: 10_000,
        isLendingRepayment: true,
      }),
      tx({ localDate: "2026-01-12", type: "expense", amountMinor: 5_000 }),
    ];
    const summary = yearReview(transactions, period, today2026);
    expect(summary.flow.grossExpenseMinor).toBe(5_000);
  });

  it("excludes investment purchase and disposal movements from flow", () => {
    const transactions = [
      tx({
        localDate: "2026-01-10",
        type: "expense",
        amountMinor: 50_000,
        investmentPurchase: { investmentId: "inv-1", lotId: "lot-1" },
      }),
      tx({
        localDate: "2026-01-11",
        type: "income",
        amountMinor: 60_000,
        investmentDisposal: { investmentId: "inv-1", disposalId: "disp-1" },
      }),
      tx({ localDate: "2026-01-12", type: "expense", amountMinor: 5_000 }),
    ];
    const summary = yearReview(transactions, period, today2026);
    expect(summary.flow.grossExpenseMinor).toBe(5_000);
    expect(summary.flow.incomeMinor).toBe(0);
  });
});

describe("yearReview — lending and investment movements", () => {
  const period = yearPeriod("calendar", 2026);

  it("lending repayments are excluded but ordinary lending spend/income count", () => {
    const transactions = [
      tx({ localDate: "2026-01-10", type: "expense", amountMinor: 3_000 }), // lent to person (spend)
      tx({
        localDate: "2026-01-11",
        type: "income",
        amountMinor: 1_000,
        isLendingRepayment: true,
      }),
    ];
    const summary = yearReview(transactions, period, today2026);
    expect(summary.flow.grossExpenseMinor).toBe(3_000);
    expect(summary.flow.incomeMinor).toBe(0);
  });
});

describe("yearReview — split transactions", () => {
  const period = yearPeriod("calendar", 2026);

  it("uses effectiveAmount (user's share) for splits", () => {
    const transactions = [
      tx({
        localDate: "2026-01-10",
        type: "expense",
        amountMinor: 10_000,
        isSplit: true,
        myPortionMinor: 4_000,
      }),
    ];
    const summary = yearReview(transactions, period, today2026);
    expect(summary.flow.grossExpenseMinor).toBe(4_000); // my share only
  });
});

describe("yearReview — safe integer arithmetic", () => {
  const period = yearPeriod("calendar", 2026);

  it("handles large paise values without floating error", () => {
    const transactions = [
      tx({ localDate: "2026-01-10", type: "income", amountMinor: 90_000_000_000 }),
      tx({ localDate: "2026-01-11", type: "expense", amountMinor: 10_000_000_000 }),
    ];
    const summary = yearReview(transactions, period, today2026);
    expect(summary.flow.incomeMinor).toBe(90_000_000_000);
    expect(summary.netCashFlowMinor).toBe(80_000_000_000);
    expect(Number.isInteger(summary.netCashFlowMinor)).toBe(true);
  });

  it("annual totals are integers for mixed sign values", () => {
    const transactions = [
      tx({ localDate: "2026-01-10", type: "income", amountMinor: 100 }),
      tx({ localDate: "2026-01-11", type: "expense", amountMinor: 70 }),
      tx({ localDate: "2026-01-12", type: "refund", amountMinor: 30 }),
    ];
    const summary = yearReview(transactions, period, today2026);
    expect(summary.flow.netExpenseMinor).toBe(40); // 70 - 30
    expect(Number.isInteger(summary.netCashFlowMinor)).toBe(true);
  });
});

describe("yearReview — merchant breakdown", () => {
  const period = yearPeriod("calendar", 2026);

  it("top merchants reuse existing supported merchant data", () => {
    const transactions = [
      tx({ localDate: "2026-01-10", type: "expense", amountMinor: 5_000, merchantName: "Merch A" }),
      tx({ localDate: "2026-01-11", type: "expense", amountMinor: 8_000, merchantName: "Merch B" }),
      tx({ localDate: "2026-01-12", type: "expense", amountMinor: 2_000, merchantName: "Merch A" }),
    ];
    const summary = yearReview(transactions, period, today2026);
    expect(summary.topMerchants).toHaveLength(2);
    const [first, second] = summary.topMerchants;
    expect(first!.name).toBe("Merch B");
    expect(first!.spendMinor).toBe(8_000);
    expect(second!.name).toBe("Merch A");
    expect(second!.spendMinor).toBe(7_000);
  });

  it("excluded-from-flow transactions do not appear in merchants", () => {
    const transactions = [
      tx({ localDate: "2026-01-10", type: "selfTransfer", amountMinor: 5_000, merchantName: "Merch X" }),
      tx({ localDate: "2026-01-11", type: "expense", amountMinor: 4_000, merchantName: "Merch Y" }),
    ];
    const summary = yearReview(transactions, period, today2026);
    expect(summary.topMerchants).toEqual([{ name: "Merch Y", transactionCount: 1, spendMinor: 4_000, incomeMinor: 0, netMinor: -4_000 }]);
  });

  it("merchant refund nets against that merchant's spend and is not income", () => {
    const transactions = [
      tx({ localDate: "2026-01-10", type: "expense", amountMinor: 5_000, merchantName: "Merch A" }),
      tx({ localDate: "2026-01-11", type: "refund", amountMinor: 2_000, merchantName: "Merch A" }),
    ];
    const summary = yearReview(transactions, period, today2026);
    const m = summary.topMerchants.find((x) => x.name === "Merch A");
    expect(m).toBeDefined();
    expect(m!.spendMinor).toBe(3_000); // 5000 - 2000
    expect(m!.incomeMinor).toBe(0); // refund is not merchant income
    expect(m!.transactionCount).toBe(2);
    expect(m!.netMinor).toBe(-3_000);
  });
});

describe("yearReview — deterministic ties", () => {
  const period = yearPeriod("calendar", 2026);

  it("tied highest spending month resolves to the earliest month", () => {
    const transactions = [
      tx({ localDate: "2026-02-10", type: "expense", amountMinor: 4_000 }),
      tx({ localDate: "2026-01-10", type: "expense", amountMinor: 4_000 }),
    ];
    const summary = yearReview(transactions, period, today2026);
    expect(summary.highestSpendingMonth).toEqual({
      month: "2026-01-01",
      amountMinor: 4_000,
    });
  });

  it("tied top spending category resolves deterministically", () => {
    const transactions = [
      tx({ localDate: "2026-01-10", type: "expense", amountMinor: 3_000, categoryId: "cat-a" }),
      tx({ localDate: "2026-01-11", type: "expense", amountMinor: 3_000, categoryId: "cat-b" }),
    ];
    const summary = yearReview(transactions, period, today2026);
    expect(summary.topSpendingCategory).toEqual({ categoryId: "cat-a", totalMinor: 3_000 });
  });
});
