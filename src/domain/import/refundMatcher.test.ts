import { describe, expect, it } from "vitest";

import { matchRefund, REFUND_WINDOW_DAYS, type ParsedCandidate } from "./refundMatcher";
import { category, transaction } from "../testing/factories";

function credit(overrides: Partial<ParsedCandidate> = {}): ParsedCandidate {
  return {
    amountMinor: 8_000,
    type: "income",
    localDate: "2026-12-10",
    merchantName: "Amazon",
    ...overrides,
  };
}

describe("refund matching", () => {
  it("reclassifies a matching credit and inherits the debit category", () => {
    const debit = transaction({
      type: "expense",
      amountMinor: 10_000,
      localDate: "2026-12-01",
      merchantName: "Amazon Pay India",
      categoryId: "shopping",
    });
    const result = matchRefund(credit(), [debit]);
    expect(result.matched?.id).toBe(debit.id);
    expect(result.candidate.type).toBe("refund");
    expect(result.candidate.categoryId).toBe("shopping");
  });

  it("accepts a same-day refund", () => {
    const debit = transaction({
      type: "expense",
      amountMinor: 10_000,
      localDate: "2026-12-10",
      merchantName: "Amazon",
    });
    expect(matchRefund(credit(), [debit]).matched?.id).toBe(debit.id);
  });

  it("rejects a credit larger than the debit", () => {
    const debit = transaction({
      type: "expense",
      amountMinor: 7_000,
      localDate: "2026-12-01",
      merchantName: "Amazon",
    });
    expect(matchRefund(credit(), [debit]).matched).toBeNull();
  });

  it("allows a refund one paise above the debit and rejects one two paise above it", () => {
    const debit = transaction({
      type: "expense",
      amountMinor: 7_999,
      localDate: "2026-12-01",
      merchantName: "Amazon",
    });
    expect(matchRefund(credit(), [debit]).matched?.id).toBe(debit.id);
    const excessive = credit({ amountMinor: 8_001 });
    expect(matchRefund(excessive, [debit])).toEqual({ candidate: excessive, matched: null });
  });

  it("rejects a credit outside the 30-day window or before the debit", () => {
    const older = transaction({
      type: "expense",
      amountMinor: 10_000,
      localDate: "2026-11-09",
      merchantName: "Amazon",
    });
    expect(matchRefund(credit(), [older]).matched).toBeNull();
    const futureDebit = transaction({
      type: "expense",
      amountMinor: 10_000,
      localDate: "2026-12-11",
      merchantName: "Amazon",
    });
    expect(matchRefund(credit(), [futureDebit]).matched).toBeNull();
  });

  it("accepts the edge of the window", () => {
    const debit = transaction({
      type: "expense",
      amountMinor: 10_000,
      localDate: "2026-11-10",
      merchantName: "Amazon",
    });
    expect(matchRefund(credit(), [debit]).matched?.id).toBe(debit.id);
    expect(REFUND_WINDOW_DAYS).toBe(30);
  });

  it("rejects a debit already claimed by another refund", () => {
    const debit = transaction({
      type: "expense",
      amountMinor: 10_000,
      localDate: "2026-12-01",
      merchantName: "Amazon",
    });
    const claimed = transaction({
      type: "refund",
      amountMinor: 10_000,
      localDate: "2026-12-05",
      refundedTransactionId: debit.id,
    });
    expect(matchRefund(credit(), [debit, claimed]).matched).toBeNull();
  });

  it("rejects excluded or non-expense debits", () => {
    for (const type of ["income", "refund", "selfTransfer", "adjustment"] as const) {
      const debit = transaction({
        type,
        amountMinor: 10_000,
        localDate: "2026-12-01",
        merchantName: "Amazon",
      });
      expect(matchRefund(credit(), [debit]).matched).toBeNull();
    }
    const settlement = transaction({
      type: "expense",
      amountMinor: 10_000,
      localDate: "2026-12-01",
      merchantName: "Amazon",
      isCardPaymentSettlement: true,
    });
    expect(matchRefund(credit(), [settlement]).matched).toBeNull();
  });

  it("falls back to explicit reversal wording", () => {
    const debit = transaction({
      type: "expense",
      amountMinor: 10_000,
      localDate: "2026-12-01",
      merchantName: "Different Merchant",
    });
    const result = matchRefund(
      credit({ merchantName: "REVERSAL OF TXN DT 12/07", amountMinor: 10_000 }),
      [debit],
    );
    expect(result.matched?.id).toBe(debit.id);
  });

  it("uses chargeback wording from the note when the credit merchant contains only whitespace", () => {
    const debit = transaction({
      type: "expense",
      amountMinor: 8_000,
      localDate: "2026-12-01",
      merchantName: "Amazon",
    });
    const undescribed = credit({ merchantName: "   ", note: "" });
    expect(matchRefund(undescribed, [debit])).toEqual({ candidate: undescribed, matched: null });
    const described = credit({ merchantName: "   ", note: "Card chargeback" });
    expect(matchRefund(described, [debit])).toMatchObject({
      candidate: { type: "refund" },
      matched: { id: debit.id },
    });
  });

  it("matches against the debit note when the merchant is missing", () => {
    const debit = transaction({
      type: "expense",
      amountMinor: 10_000,
      localDate: "2026-12-01",
      note: "Amazon marketplace",
    });
    expect(matchRefund(credit(), [debit]).matched?.id).toBe(debit.id);
  });

  it("prefers the closest amount, then the most recent debit", () => {
    const near = transaction({
      type: "expense",
      amountMinor: 9_000,
      localDate: "2026-12-01",
      merchantName: "Amazon",
    });
    const far = transaction({
      type: "expense",
      amountMinor: 10_000,
      localDate: "2026-12-05",
      merchantName: "Amazon",
    });
    expect(matchRefund(credit({ amountMinor: 8_900 }), [near, far]).matched?.id).toBe(near.id);
    expect(matchRefund(credit({ amountMinor: 8_900 }), [far, near]).matched?.id).toBe(near.id);

    const older = transaction({
      type: "expense",
      amountMinor: 9_000,
      localDate: "2026-12-01",
      merchantName: "Amazon",
    });
    const newer = transaction({
      type: "expense",
      amountMinor: 9_000,
      localDate: "2026-12-05",
      merchantName: "Amazon",
    });
    expect(matchRefund(credit({ amountMinor: 8_500 }), [older, newer]).matched?.id).toBe(newer.id);
  });

  it("leaves non-income candidates untouched", () => {
    const debit = transaction({
      type: "expense",
      amountMinor: 10_000,
      localDate: "2026-12-01",
      merchantName: "Amazon",
    });
    const expense = credit({ type: "expense" });
    expect(matchRefund(expense, [debit])).toEqual({ candidate: expense, matched: null });
  });

  it("keeps the candidate category when the debit has none", () => {
    const debit = transaction({
      type: "expense",
      amountMinor: 10_000,
      localDate: "2026-12-01",
      merchantName: "Amazon",
    });
    expect(matchRefund(credit({ categoryId: "other" }), [debit]).candidate.categoryId).toBe(
      "other",
    );
  });

  it("categorises the fixture", () => {
    expect(category({ name: "Shopping" }).name).toBe("Shopping");
  });
});
