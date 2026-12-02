import { describe, expect, it } from "vitest";

import {
  candidateForLine,
  isStatementLineMatched,
  reconcileStatement,
  type StatementLineItem,
} from "./statementReconciler";
import { account, transaction } from "../testing/factories";

const CARD = account({ id: "card", type: "creditCard", lastFourDigits: "1234" });
const BANK = account({ id: "bank", type: "bank", lastFourDigits: "9876" });

function line(overrides: Partial<StatementLineItem> = {}): StatementLineItem {
  return {
    amountMinor: 10_000,
    isCredit: false,
    localDate: "2026-12-01",
    description: "Amazon",
    ...overrides,
  };
}

describe("statement line matching", () => {
  it("matches date, exact paise, direction and last-4", () => {
    const debit = transaction({
      type: "expense",
      amountMinor: 10_000,
      localDate: "2026-12-01",
      accountId: "card",
    });
    expect(isStatementLineMatched(line({ lastFourDigits: "1234" }), [debit], [CARD, BANK])).toBe(
      true,
    );
  });

  it("allows a one-day drift in either direction", () => {
    const debit = transaction({
      type: "expense",
      amountMinor: 10_000,
      localDate: "2026-12-02",
    });
    expect(isStatementLineMatched(line(), [debit], [])).toBe(true);
    const twoDays = transaction({
      type: "expense",
      amountMinor: 10_000,
      localDate: "2026-12-03",
    });
    expect(isStatementLineMatched(line(), [twoDays], [])).toBe(false);
  });

  it("requires exact paise", () => {
    const debit = transaction({ type: "expense", amountMinor: 9_999 });
    expect(isStatementLineMatched(line(), [debit], [])).toBe(false);
  });

  it("requires a matching debit/credit direction", () => {
    const expense = transaction({ type: "expense", amountMinor: 10_000 });
    expect(isStatementLineMatched(line({ isCredit: true }), [expense], [])).toBe(false);
    const income = transaction({ type: "income", amountMinor: 10_000 });
    expect(isStatementLineMatched(line({ isCredit: true }), [income], [])).toBe(true);
    const refund = transaction({ type: "refund", amountMinor: 10_000 });
    expect(isStatementLineMatched(line({ isCredit: true }), [refund], [])).toBe(true);
  });

  it("requires the resolved account when last-4 is present", () => {
    const debit = transaction({
      type: "expense",
      amountMinor: 10_000,
      accountId: "bank",
    });
    expect(isStatementLineMatched(line({ lastFourDigits: "1234" }), [debit], [CARD, BANK])).toBe(
      false,
    );
  });

  it("ignores an unknown last-4 instead of failing the account check", () => {
    const debit = transaction({ type: "expense", amountMinor: 10_000, accountId: "bank" });
    expect(isStatementLineMatched(line({ lastFourDigits: "0000" }), [debit], [CARD, BANK])).toBe(
      true,
    );
  });
});

describe("reconciliation candidates", () => {
  it("builds an expense candidate for a debit", () => {
    const candidate = candidateForLine(line(), []);
    expect(candidate.parsed.type).toBe("expense");
    expect(candidate.parsed.amountMinor).toBe(10_000);
    expect(candidate.matchedRefundTransactionId).toBeNull();
  });

  it("runs credits through refund matching", () => {
    const debit = transaction({
      type: "expense",
      amountMinor: 10_000,
      localDate: "2026-12-01",
      merchantName: "Amazon",
      categoryId: "shopping",
    });
    const candidate = candidateForLine(
      line({ isCredit: true, description: "REFUND Amazon", amountMinor: 10_000 }),
      [debit],
    );
    expect(candidate.parsed.type).toBe("refund");
    expect(candidate.matchedRefundTransactionId).toBe(debit.id);
  });

  it("counts matches and returns unmatched review rows", () => {
    const matched = transaction({
      type: "expense",
      amountMinor: 10_000,
      localDate: "2026-12-01",
    });
    const result = reconcileStatement(
      [line(), line({ amountMinor: 25_000, description: "Other" })],
      [matched],
      [],
    );
    expect(result.matchedCount).toBe(1);
    expect(result.unmatched).toHaveLength(1);
    expect(result.unmatched[0]?.rawDescription).toBe("Other");
  });
});
