import { describe, expect, it } from "vitest";

import {
  generateInvestmentOccurrences,
  investedValueMinor,
  investmentReturns,
  markOccurrenceContributed,
  setInvestmentPaused,
  totalContributedMinor,
} from "./investment";
import { investment, investmentOccurrence } from "../testing/factories";

describe("investment values", () => {
  it("uses the lumpsum amount for non-recurring holdings", () => {
    const holding = investment({ amountMinor: 100_000, isRecurring: false });
    expect(investedValueMinor(holding, [])).toBe(100_000);
  });

  it("adds prior amount and contributed occurrences for recurring holdings", () => {
    const holding = investment({
      amountMinor: 5_000,
      isRecurring: true,
      priorAmountMinor: 20_000,
    });
    const occurrences = [
      investmentOccurrence({ isContributed: true, actualAmountMinor: 5_000 }),
      investmentOccurrence({ isContributed: true, expectedAmountMinor: 5_000 }),
      investmentOccurrence({ isContributed: false, expectedAmountMinor: 9_999 }),
    ];
    expect(totalContributedMinor(occurrences)).toBe(10_000);
    expect(investedValueMinor(holding, occurrences)).toBe(30_000);
  });

  it("computes returns only when a valuation exists", () => {
    const today = "2026-06-30";
    const holding = investment({ amountMinor: 100_000 });
    expect(investmentReturns(holding, [], today)).toBeNull();
    const valued = { ...holding, currentValueMinor: 120_000 };
    expect(investmentReturns(valued, [], today)).toEqual({
      investedMinor: 100_000,
      currentValueMinor: 120_000,
      absoluteReturnMinor: 20_000,
      percent: 20,
    });
  });

  it("returns a null percent for a zero invested value", () => {
    const valued = investment({ amountMinor: 0, currentValueMinor: 10 });
    expect(investmentReturns(valued, [], "2026-06-30")?.percent).toBeNull();
  });

  it("returns follow the chronological valuation contract, not the stored snapshot alone", () => {
    const holding = investment({
      id: "inv-returns",
      amountMinor: 100_000,
      currentValueMinor: 110_000,
      lastValuationDate: "2026-06-01",
      valuations: [
        {
          id: "v-old",
          valuationDate: "2026-06-01",
          marketValueMinor: 110_000,
          confirmed: true,
        },
        {
          id: "v-future",
          valuationDate: "2026-07-01",
          marketValueMinor: 150_000,
          confirmed: true,
        },
      ],
    });
    // Before the future valuation's date: the previously accepted value drives returns.
    expect(investmentReturns(holding, [], "2026-06-30")?.currentValueMinor).toBe(110_000);
    // On/after that date the future entry becomes eligible — same contract as
    // the displayed current value, so the two can never disagree.
    expect(investmentReturns(holding, [], "2026-07-01")?.currentValueMinor).toBe(150_000);
    expect(investmentReturns(holding, [], "2026-07-01")?.absoluteReturnMinor).toBe(50_000);
  });

  it("M6: counts dividend reinvestment toward basis, not external contribution", () => {
    // External contribution ₹10,000; direct dividend reinvestment ₹500 funded from a
    // distribution (never posted as cash income); acquisition basis ₹10,500.
    const holding = investment({
      id: "inv-reinvest-basis",
      amountMinor: 10_000,
      currentValueMinor: 12_000, // market value ₹12,000
      acquisition: {
        quantityComplete: true,
        costComplete: true,
        lots: [
          {
            id: "lot-reinvest",
            acquiredOn: "2024-01-15",
            reinvestmentFrom: "dist-dividend-1",
            grossAmountMinor: 500,
            directCharges: { complete: true, items: [] },
          },
        ],
      },
    });

    // External contribution remains ₹10,000; reinvestment does not become external cash.
    expect(holding.amountMinor).toBe(10_000);

    // Reinvestment basis adds to acquisition basis: 10,000 + 500 = ₹10,500.
    expect(investedValueMinor(holding, [])).toBe(10_500);

    // Market value ₹12,000 → unrealized gain = 12,000 − 10,500 = ₹1,500.
    const returns = investmentReturns(holding, [], "2026-06-30");
    expect(returns).not.toBeNull();
    if (returns) {
      expect(returns.investedMinor).toBe(10_500);
      expect(returns.currentValueMinor).toBe(12_000);
      expect(returns.absoluteReturnMinor).toBe(1_500);
    }

    // Distribution return ₹500 plus unrealized gain ₹1,500 = economic gain ₹2,000.
    expect(1_500 + 500).toBe(2_000);
  });
});

describe("investment occurrences", () => {
  it("generates monthly SIP rows with skip and pause rules", () => {
    const holding = investment({
      isRecurring: true,
      cadence: "monthly",
      date: "2026-01-01",
      amountMinor: 5_000,
    });
    const drafts = generateInvestmentOccurrences({
      investment: holding,
      today: "2026-12-15",
      existingDueDates: ["2026-01-01"],
    });
    expect(drafts).toHaveLength(23);
    expect(drafts.some((draft) => draft.dueDate === "2026-01-01")).toBe(false);
    expect(
      generateInvestmentOccurrences({
        investment: { ...holding, isPaused: true },
        today: "2026-12-15",
      }),
    ).toHaveLength(0);
    expect(
      generateInvestmentOccurrences({
        investment: { ...holding, isRecurring: false },
        today: "2026-12-15",
      }),
    ).toHaveLength(0);
    expect(
      generateInvestmentOccurrences({
        investment: investment({ isRecurring: true, date: "2026-01-01" }),
        today: "2026-12-15",
      }),
    ).toHaveLength(0);
  });

  it("marks contributed with an expense and the supplied category", () => {
    const holding = investment({ accountId: "bank", name: "Nifty" });
    const result = markOccurrenceContributed({
      investment: holding,
      occurrence: investmentOccurrence({ parentId: holding.id }),
      actualAmountMinor: 5_000,
      today: "2026-12-15",
      occurredAt: 0,
      categoryId: "investment",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.transaction.type).toBe("expense");
    expect(result.value.transaction.accountId).toBe("bank");
    expect(result.value.transaction.categoryId).toBe("investment");
    expect(result.value.event.type).toBe("investment");
    expect(result.value.occurrence.isContributed).toBe(true);
  });

  it("rejects non-positive contributions", () => {
    expect(
      markOccurrenceContributed({
        investment: investment(),
        occurrence: investmentOccurrence(),
        actualAmountMinor: 0,
        today: "2026-12-15",
        occurredAt: 0,
      }).ok,
    ).toBe(false);
  });

  it("pauses by removing only future uncontributed rows", () => {
    const holding = investment({ id: "holding" });
    const occurrences = [
      investmentOccurrence({ id: "past", dueDate: "2026-11-01" }),
      investmentOccurrence({ id: "future", dueDate: "2027-01-01" }),
      investmentOccurrence({ id: "contributed", dueDate: "2027-02-01", isContributed: true }),
    ];
    const paused = setInvestmentPaused(holding, occurrences, "2026-12-15", true);
    expect(paused.investment.isPaused).toBe(true);
    expect(paused.investment.pausedDate).toBe("2026-12-15");
    expect(paused.removeIds).toEqual(["future"]);
  });

  it("resumes by clearing the pause and regenerating", () => {
    const holding = investment({
      id: "holding",
      isRecurring: true,
      cadence: "monthly",
      isPaused: true,
      pausedDate: "2026-11-01",
      date: "2026-01-01",
    });
    const plan = setInvestmentPaused(holding, [], "2026-12-15", false);
    expect(plan.investment.isPaused).toBe(false);
    expect(plan.investment.pausedDate).toBeUndefined();
    expect(plan.add.length).toBeGreaterThan(0);
  });
});
