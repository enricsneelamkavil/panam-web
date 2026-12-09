import { describe, expect, it } from "vitest";

import {
  cardUtilization,
  creditCardLimitSummary,
  feeWaiverStatus,
  feeYearSpendMinor,
  feeYearWindow,
  isOutstandingOverdue,
  nextMonthlyDay,
  outstandingDueDate,
  planCardPayment,
  planCardPaymentReversal,
  statementDueDate,
  statementPeriod,
  utilizationBand,
} from "./card";
import { account, cardPayment, transaction } from "../testing/factories";

describe("statement cycle", () => {
  const card = account({
    type: "creditCard",
    statementDay: 20,
    dueDay: 5,
    balanceMinor: 80_000,
  });

  it("finds the next statement day, including today", () => {
    expect(nextMonthlyDay("2026-12-15", 20)).toBe("2026-12-20");
    expect(nextMonthlyDay("2026-12-20", 20)).toBe("2026-12-20");
    expect(nextMonthlyDay("2026-12-21", 20)).toBe("2027-01-20");
  });

  it("clamps days that do not exist in the month", () => {
    expect(nextMonthlyDay("2026-02-10", 31)).toBe("2026-02-28");
    expect(statementPeriod(account({ statementDay: 31 }), "2026-02-10")).toEqual({
      start: "2026-01-31",
      end: "2026-02-28",
    });
  });

  it("returns the most recently closed window", () => {
    expect(statementPeriod(card, "2026-12-15")).toEqual({
      start: "2026-11-20",
      end: "2026-12-20",
    });
    expect(statementPeriod(account({ type: "creditCard" }), "2026-12-15")).toBeNull();
  });

  it("pairs a due date in the next month when the due day is earlier", () => {
    expect(statementDueDate(card, "2026-11-20")).toBe("2026-12-05");
    expect(statementDueDate(card, "2026-12-20")).toBe("2027-01-05");
    const sameMonth = account({ type: "creditCard", statementDay: 5, dueDay: 25 });
    expect(statementDueDate(sameMonth, "2026-12-05")).toBe("2026-12-25");
  });

  it("flags an overdue outstanding bill", () => {
    const overdue = account({ type: "creditCard", statementDay: 20, dueDay: 5 });
    expect(outstandingDueDate(overdue, "2026-12-06")).toBe("2026-12-05");
    expect(isOutstandingOverdue(overdue, "2026-12-06")).toBe(true);
    expect(isOutstandingOverdue(overdue, "2026-12-05")).toBe(false);
  });
});

describe("utilization", () => {
  it("is null without a positive limit", () => {
    expect(cardUtilization(account({ type: "creditCard" }))).toBeNull();
    expect(
      cardUtilization(account({ type: "creditCard", creditLimitMinor: 0, balanceMinor: 10 })),
    ).toBeNull();
  });

  it("never goes below zero and bands at 30%/70%", () => {
    const card = account({
      type: "creditCard",
      creditLimitMinor: 100_000,
      balanceMinor: 25_000,
    });
    expect(cardUtilization(card)).toBe(0.25);
    expect(utilizationBand(0.25)).toBe("green");
    expect(utilizationBand(0.3)).toBe("yellow");
    expect(utilizationBand(0.7)).toBe("red");
    expect(
      cardUtilization(account({ type: "creditCard", creditLimitMinor: 100, balanceMinor: -50 })),
    ).toBe(0);
  });
});

describe("fee year", () => {
  const card = account({
    type: "creditCard",
    id: "card",
    feeYearStartDate: "2026-06-01",
    feeWaiverSpendTargetMinor: 100_000,
  });

  it("rolls the fee year forward until it contains today", () => {
    expect(feeYearWindow(card, "2026-12-15")).toEqual({
      start: "2026-06-01",
      end: "2027-06-01",
    });
    expect(feeYearWindow(card, "2027-06-01")).toEqual({
      start: "2027-06-01",
      end: "2028-06-01",
    });
  });

  it("sums card purchases and excludes payment legs", () => {
    const transactions = [
      transaction({
        accountId: "card",
        type: "expense",
        amountMinor: 40_000,
        localDate: "2026-07-01",
      }),
      transaction({
        accountId: "card",
        type: "expense",
        amountMinor: 20_000,
        localDate: "2026-08-01",
      }),
      transaction({
        accountId: "card",
        type: "expense",
        amountMinor: 99_999,
        localDate: "2026-05-31",
      }),
      transaction({
        accountId: "card",
        type: "refund",
        amountMinor: 10_000,
        localDate: "2026-07-02",
      }),
      transaction({
        id: "leg",
        accountId: "card",
        type: "expense",
        amountMinor: 30_000,
        localDate: "2026-07-03",
      }),
    ];
    const payments = [cardPayment({ cardId: "card", sourceTransactionId: "leg" })];
    expect(feeYearSpendMinor(card, transactions, payments, "2026-12-15")).toBe(60_000);
  });

  it("computes progress, remaining and days left", () => {
    const transactions = [
      transaction({
        accountId: "card",
        type: "expense",
        amountMinor: 60_000,
        localDate: "2026-07-01",
      }),
    ];
    expect(feeWaiverStatus(card, transactions, [], "2026-12-15")).toEqual({
      spendMinor: 60_000,
      targetMinor: 100_000,
      progress: 0.6,
      remainingMinor: 40_000,
      daysLeft: 168,
    });
  });

  it("returns null without a target or fee-year start", () => {
    expect(feeWaiverStatus(account({ type: "creditCard" }), [], [], "2026-12-15")).toBeNull();
    expect(feeYearWindow(account({ type: "creditCard" }), "2026-12-15")).toBeNull();
  });
});

describe("card payments", () => {
  it("settles the principal and books the extra amount separately", () => {
    const result = planCardPayment({
      type: "billPayment",
      amountMinor: 100_000,
      extraUnloggedAmountMinor: 5_000,
      extraAmountCategoryId: "fees",
      date: "2026-12-15",
      note: "",
      cardId: "card",
      cardName: "Visa",
      sourceAccountId: "bank",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.settlementAmountMinor).toBe(95_000);
    expect(result.value.cardDeltaMinor).toBe(-100_000);
    expect(result.value.sourceTransaction?.isCardPaymentSettlement).toBe(true);
    expect(result.value.feeTransaction).toMatchObject({
      amountMinor: 5_000,
      categoryId: "fees",
      isCardPaymentSettlement: false,
    });
  });

  it("books a cash-advance fee separately", () => {
    const result = planCardPayment({
      type: "cashAdvance",
      amountMinor: 50_000,
      feeAmountMinor: 2_500,
      date: "2026-12-15",
      note: "",
      cardId: "card",
      sourceAccountId: "bank",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.settlementAmountMinor).toBe(50_000);
    expect(result.value.feeTransaction?.amountMinor).toBe(2_500);
    expect(result.value.sourceTransaction?.note).toContain("Advance payment");
  });

  it("applies the settlement category and an explicit instant to both legs", () => {
    const result = planCardPayment({
      type: "cashAdvance",
      amountMinor: 50_000,
      feeAmountMinor: 2_500,
      sourceCategoryId: "credit-card-bill",
      date: "2026-12-15",
      occurredAt: 1_700_000_000_000,
      note: "",
      cardId: "card",
      sourceAccountId: "bank",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.sourceTransaction).toMatchObject({
      categoryId: "credit-card-bill",
      occurredAt: 1_700_000_000_000,
    });
    expect(result.value.feeTransaction).toMatchObject({
      categoryId: "credit-card-bill",
      occurredAt: 1_700_000_000_000,
    });
  });

  it("defaults the instant to the start of the payment day", () => {
    const result = planCardPayment({
      type: "billPayment",
      amountMinor: 10_000,
      date: "2026-12-15",
      note: "",
      cardId: "card",
      sourceAccountId: "bank",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.sourceTransaction?.occurredAt).toBe(Date.parse("2026-12-14T18:30:00.000Z"));
  });

  it("does not create legs without a source account", () => {
    const result = planCardPayment({
      type: "billPayment",
      amountMinor: 10_000,
      date: "2026-12-15",
      note: "",
      cardId: "card",
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.sourceTransaction).toBeNull();
      expect(result.value.feeTransaction).toBeNull();
      expect(result.value.cardDeltaMinor).toBe(-10_000);
    }
  });

  it("validates amounts and extra over the total", () => {
    expect(
      planCardPayment({
        type: "billPayment",
        amountMinor: 0,
        date: "2026-12-15",
        note: "",
        cardId: "card",
      }).ok,
    ).toBe(false);
    expect(
      planCardPayment({
        type: "billPayment",
        amountMinor: 100,
        extraUnloggedAmountMinor: 101,
        date: "2026-12-15",
        note: "",
        cardId: "card",
      }).ok,
    ).toBe(false);
    expect(
      planCardPayment({
        type: "cashAdvance",
        amountMinor: 100,
        feeAmountMinor: -1,
        date: "2026-12-15",
        note: "",
        cardId: "card",
      }).ok,
    ).toBe(false);
  });

  it("reports the legs to reverse", () => {
    expect(
      planCardPaymentReversal(
        cardPayment({
          amountMinor: 10_000,
          sourceTransactionId: "source",
          feeTransactionId: "fee",
        }),
      ),
    ).toEqual({
      sourceTransactionId: "source",
      feeTransactionId: "fee",
      cardDeltaMinor: 10_000,
    });
  });
});

describe("credit-card portfolio limits", () => {
  const card = (overrides: Parameters<typeof account>[0] = {}) =>
    account({ type: "creditCard", ...overrides });

  it("weights aggregate utilisation by card limits rather than averaging percentages", () => {
    const summary = creditCardLimitSummary([
      card({ creditLimitMinor: 10_000, balanceMinor: 2_500 }),
      card({ creditLimitMinor: 30_000, balanceMinor: 15_000 }),
      card({ creditLimitMinor: 20_000, balanceMinor: 5_000 }),
      account({ type: "bank", balanceMinor: 999_999 }),
    ]);
    expect(summary.totalCreditLimitMinor).toBe(60_000);
    expect(summary.aggregateUtilisedCreditMinor).toBe(22_500);
    expect(summary.aggregateApplicableCreditLimitMinor).toBe(60_000);
    expect(summary.overallUtilization).toBe(0.375);
    expect(summary.totalCreditLimitComplete).toBe(true);
    expect(summary.overallUtilizationReliable).toBe(true);
    expect(summary.incompleteLimitData).toBe(false);
  });

  it("distinguishes known zero limits from missing limits", () => {
    const knownZero = creditCardLimitSummary([
      card({ creditLimitMinor: 0, balanceMinor: 0 }),
      card({ creditLimitMinor: 10_000, balanceMinor: 5_000 }),
    ]);
    expect(knownZero.totalCreditLimitComplete).toBe(true);
    expect(knownZero.zeroLimitCount).toBe(1);
    expect(knownZero.overallUtilization).toBe(0.5);

    const missing = creditCardLimitSummary([
      card({ balanceMinor: 0 }),
      card({ creditLimitMinor: 10_000, balanceMinor: 5_000 }),
    ]);
    expect(missing.totalCreditLimitComplete).toBe(false);
    expect(missing.totalCreditLimitKnown).toBe(true);
    expect(missing.totalCreditLimitMinor).toBe(10_000);
    expect(missing.missingLimitCount).toBe(1);
    expect(missing.incompleteLimitData).toBe(true);
    expect(missing.overallUtilization).toBe(0.5); // reliable for known applicable cards only
    expect(missing.incompleteLimitData).toBe(true); // portfolio totals are incomplete
  });

  it("does not invent utilisation when no positive known limit applies", () => {
    const noLimit = creditCardLimitSummary([card({ balanceMinor: 0 })]);
    expect(noLimit.totalCreditLimitComplete).toBe(false);
    expect(noLimit.totalCreditLimitKnown).toBe(false);
    expect(noLimit.overallUtilization).toBeNull();
    expect(noLimit.incompleteLimitData).toBe(true);

    const noLimitWithDebt = creditCardLimitSummary([card({ balanceMinor: 5_000 })]);
    expect(noLimitWithDebt.excludedUtilisedCreditMinor).toBe(5_000);
    expect(noLimitWithDebt.overallUtilization).toBeNull();
  });

  it("handles known zero limits with utilised credit safely", () => {
    const summary = creditCardLimitSummary([card({ creditLimitMinor: 0, balanceMinor: 5_000 })]);
    expect(summary.totalCreditLimitComplete).toBe(true); // a known zero limit is not missing
    expect(summary.zeroLimitCount).toBe(1);
    expect(summary.excludedUtilisedCreditMinor).toBe(5_000);
    expect(summary.overallUtilization).toBeNull();
    expect(summary.incompleteLimitData).toBe(true);
  });

  it("clamps per-card overpayments at zero without reducing other cards' utilised credit", () => {
    const summary = creditCardLimitSummary([
      card({ creditLimitMinor: 10_000, balanceMinor: -5_000 }),
      card({ creditLimitMinor: 10_000, balanceMinor: 5_000 }),
    ]);
    expect(summary.aggregateUtilisedCreditMinor).toBe(5_000);
    expect(summary.overallUtilization).toBe(0.25);

    const allOverpaid = creditCardLimitSummary([
      card({ creditLimitMinor: 10_000, balanceMinor: -5_000 }),
    ]);
    expect(allOverpaid.aggregateUtilisedCreditMinor).toBe(0);
    expect(allOverpaid.overallUtilization).toBe(0);
  });

  it("preserves over-limit utilisation above 100%", () => {
    const summary = creditCardLimitSummary([
      card({ creditLimitMinor: 10_000, balanceMinor: 15_000 }),
      card({ creditLimitMinor: 10_000, balanceMinor: -5_000 }),
    ]);
    expect(summary.overallUtilization).toBe(0.75); // aggregate across portfolio, not per-card max
  });

  it("preserves a single over-limit card above 100%", () => {
    const summary = creditCardLimitSummary([
      card({ creditLimitMinor: 10_000, balanceMinor: 15_000 }),
    ]);
    expect(summary.overallUtilization).toBe(1.5);
  });

  it("rejects invalid limits and invalid runtime numbers without NaN or Infinity", () => {
    const summary = creditCardLimitSummary([
      card({ creditLimitMinor: Number.NaN, balanceMinor: Number.NaN }),
      card({ creditLimitMinor: -1, balanceMinor: Number.POSITIVE_INFINITY }),
      card({ creditLimitMinor: 10_000, balanceMinor: 2_500 }),
    ]);
    expect(summary.invalidLimitCount).toBe(2);
    expect(summary.totalCreditLimitComplete).toBe(false);
    expect(summary.totalCreditLimitMinor).toBe(10_000);
    expect(summary.aggregateUtilisedCreditMinor).toBe(2_500);
    expect(Object.values(summary).every((v) => typeof v !== "number" || Number.isFinite(v))).toBe(
      true,
    );
    expect(summary.overallUtilization === null || Number.isFinite(summary.overallUtilization)).toBe(
      true,
    );
  });
});
