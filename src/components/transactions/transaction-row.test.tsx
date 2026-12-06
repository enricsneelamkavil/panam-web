import { describe, expect, it } from "vitest";

import { transaction } from "@/domain/testing/factories";

import { paymentMethodText, transactionDirection } from "./transaction-row";

describe("transactionDirection (existing semantics, not raw amount sign)", () => {
  it("expense + taxAndFee are debit", () => {
    expect(transactionDirection(transaction({ type: "expense", amountMinor: 10_000 }))).toBe(
      "debit",
    );
    expect(transactionDirection(transaction({ type: "taxAndFee", amountMinor: 10_000 }))).toBe(
      "debit",
    );
  });
  it("income + interest + dividend + refund are credit", () => {
    for (const type of ["income", "interest", "dividend", "refund"] as const) {
      expect(transactionDirection(transaction({ type, amountMinor: 10_000 }))).toBe("credit");
    }
  });
  it("a positive stored amount does not make everything credit", () => {
    expect(transactionDirection(transaction({ type: "expense", amountMinor: 10_000 }))).toBe(
      "debit",
    );
    expect(transactionDirection(transaction({ type: "adjustment", amountMinor: 10_000 }))).toBe(
      "adjustment",
    );
  });
  it("refund stays credit-like (still reduces expense in totals, not income)", () => {
    expect(transactionDirection(transaction({ type: "refund", amountMinor: 4_000 }))).toBe(
      "credit",
    );
  });
  it("credit-card-settlement + card expenses keep type semantics; not inferred from card balance", () => {
    expect(
      transactionDirection(
        transaction({ type: "expense", amountMinor: 10_000, isCardPaymentSettlement: false }),
      ),
    ).toBe("debit");
    expect(
      transactionDirection(
        transaction({ type: "expense", amountMinor: 10_000, isCardPaymentSettlement: true }),
      ),
    ).toBe("debit"); // unchanged; financial exclusion handled elsewhere, not here
  });
  it("transfers + cash withdrawals are transfers", () => {
    expect(transactionDirection(transaction({ type: "selfTransfer", amountMinor: 10_000 }))).toBe(
      "transfer",
    );
    expect(transactionDirection(transaction({ type: "cashWithdrawal", amountMinor: 10_000 }))).toBe(
      "transfer",
    );
  });
  it("adjustments are preserved distinctly (no forced debit/credit), incl. negative", () => {
    expect(transactionDirection(transaction({ type: "adjustment", amountMinor: 10_000 }))).toBe(
      "adjustment",
    );
    expect(transactionDirection(transaction({ type: "adjustment", amountMinor: -10_000 }))).toBe(
      "adjustment",
    );
  });
});

describe("paymentMethodText reuses selector label mapping; no lowercase enums", () => {
  it("maps PaymentMethod to selector labels", () => {
    expect(paymentMethodText(transaction({ paymentMethod: "upi" }))).toBe("UPI");
    expect(paymentMethodText(transaction({ paymentMethod: "card" }))).toBe("Card");
    expect(paymentMethodText(transaction({ paymentMethod: "netBanking" }))).toBe("Bank");
    expect(paymentMethodText(transaction({ paymentMethod: "cash" }))).toBe("Cash");
    expect(paymentMethodText(transaction({ paymentMethod: "wallet" }))).toBe("Wallet");
    expect(paymentMethodText(transaction({ paymentMethod: "other" }))).toBe("Other");
  });
  it("falls back to raw source label, then empty; no lowercase internal enum", () => {
    expect(
      paymentMethodText(transaction({ paymentMethodsRaw: "UPI" })),
    ).toBe("UPI");
    expect(
      paymentMethodText(transaction({})),
    ).toBe("");
  });
});
