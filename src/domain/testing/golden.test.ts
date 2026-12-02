import { describe, expect, it } from "vitest";

import {
  flowTotals,
  categoryTotals,
  netWorthBreakdown,
  burnMetrics,
} from "../services/aggregation";
import {
  upcomingDueItems,
  unpaidCommitmentsThroughMonthEnd,
  outlook12Months,
  totalDueMinor,
} from "../services/dues";
import {
  GOLDEN_EXPECTED,
  GOLDEN_TODAY,
  goldenAccounts,
  goldenEmiInstallments,
  goldenEmis,
  goldenInvestmentOccurrences,
  goldenInvestments,
  goldenLoanInstallments,
  goldenLoans,
  goldenRecurringOccurrences,
  goldenRecurringPayments,
  goldenTransactions,
} from "./golden";

const duesInput = {
  recurringOccurrences: goldenRecurringOccurrences,
  recurringPayments: goldenRecurringPayments,
  investmentOccurrences: goldenInvestmentOccurrences,
  investments: goldenInvestments,
  emiInstallments: goldenEmiInstallments,
  emis: goldenEmis,
  loanInstallments: goldenLoanInstallments,
  loans: goldenLoans,
};

describe("golden dataset — December 2026", () => {
  it("produces the documented flow totals", () => {
    const totals = flowTotals(goldenTransactions, {
      start: "2026-12-01",
      endExclusive: "2027-01-01",
    });
    expect(totals).toEqual({
      incomeMinor: GOLDEN_EXPECTED.incomeMinor,
      grossExpenseMinor: GOLDEN_EXPECTED.grossExpenseMinor,
      refundMinor: GOLDEN_EXPECTED.refundMinor,
      netExpenseMinor: GOLDEN_EXPECTED.netExpenseMinor,
    });
  });

  it("reconciles category totals to net expense", () => {
    const totals = categoryTotals(goldenTransactions);
    const byId = new Map(totals.map((entry) => [entry.categoryId, entry.totalMinor]));
    expect(byId.get("rent-cat")).toBe(GOLDEN_EXPECTED.categoryTotals["rent-cat"]);
    expect(byId.get("food-cat")).toBe(GOLDEN_EXPECTED.categoryTotals["food-cat"]);
    expect(byId.get("fees-cat")).toBe(GOLDEN_EXPECTED.categoryTotals["fees-cat"]);
    expect(totals.reduce((sum, entry) => sum + entry.totalMinor, 0)).toBe(
      GOLDEN_EXPECTED.netExpenseMinor,
    );
  });

  it("reports canonical worth with card debt subtracted", () => {
    expect(netWorthBreakdown(goldenAccounts)).toEqual({
      availableMinor: GOLDEN_EXPECTED.availableMinor,
      cardOutstandingMinor: GOLDEN_EXPECTED.cardOutstandingMinor,
      netWorthMinor: GOLDEN_EXPECTED.netWorthMinor,
    });
  });

  it("includes loans in commitments and safe-to-spend", () => {
    expect(unpaidCommitmentsThroughMonthEnd(duesInput, GOLDEN_TODAY)).toBe(
      GOLDEN_EXPECTED.commitmentsMinor,
    );
    const metrics = burnMetrics(
      goldenAccounts,
      goldenTransactions,
      GOLDEN_TODAY,
      GOLDEN_EXPECTED.commitmentsMinor,
    );
    expect(metrics.monthlyBurnMinor).toBe(GOLDEN_EXPECTED.monthlyBurnMinor);
    expect(metrics.safeToSpendMinor).toBe(GOLDEN_EXPECTED.safeToSpendMinor);
  });

  it("includes loans in the next seven days of dues", () => {
    const dues = upcomingDueItems(duesInput, GOLDEN_TODAY);
    expect(dues.map((item) => item.source)).toEqual(["loan", "recurring"]);
    expect(totalDueMinor(dues)).toBe(GOLDEN_EXPECTED.upcomingDuesMinor);
  });

  it("includes loans in the 12-month outlook", () => {
    const outlook = outlook12Months(duesInput, GOLDEN_TODAY);
    expect(outlook.some((item) => item.source === "loan")).toBe(true);
    expect(totalDueMinor(outlook)).toBe(GOLDEN_EXPECTED.outlookMinor);
  });
});
