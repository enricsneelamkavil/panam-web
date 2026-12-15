import { describe, expect, it } from "vitest";

import { statementArithmetic, type StatementArithmeticInput } from "./statementArithmetic";

function input(overrides: Partial<StatementArithmeticInput> = {}): StatementArithmeticInput {
  return {
    sectionId: "section-1",
    instrument: "bank",
    openingBalance: 100_000,
    closingBalance: 115_000,
    lines: [
      { amountMinor: 20_000, isCredit: true },
      { amountMinor: 5_000, isCredit: false },
    ],
    ...overrides,
  };
}

describe("statement arithmetic reconciliation — bank", () => {
  it("balances when opening plus credits minus debits equals closing", () => {
    const result = statementArithmetic(input());
    expect(result.status).toBe("balanced");
    expect(result.credits).toBe(20_000);
    expect(result.debits).toBe(5_000);
    expect(result.expectedClosing).toBe(115_000);
    expect(result.reportedClosing).toBe(115_000);
    expect(result.difference).toBe(0);
    expect(result.reason).toBeNull();
  });

  it("reports a positive discrepancy when expected exceeds reported", () => {
    const result = statementArithmetic(input({ closingBalance: 100_000 }));
    expect(result.status).toBe("unbalanced");
    expect(result.expectedClosing).toBe(115_000);
    expect(result.difference).toBe(15_000);
    expect(result.reason).not.toBeNull();
  });

  it("reports a negative discrepancy when reported exceeds expected", () => {
    const result = statementArithmetic(input({ closingBalance: 130_000 }));
    expect(result.status).toBe("unbalanced");
    expect(result.difference).toBe(-15_000);
  });

  it("handles zero opening balance", () => {
    const result = statementArithmetic(input({ openingBalance: 0, closingBalance: 15_000 }));
    expect(result.status).toBe("balanced");
    expect(result.expectedClosing).toBe(15_000);
  });

  it("treats only isCredit=false lines as debits", () => {
    const result = statementArithmetic(
      input({
        lines: [
          { amountMinor: 10_000, isCredit: true },
          { amountMinor: 10_000, isCredit: false },
          { amountMinor: 30_000, isCredit: true },
        ],
        openingBalance: 0,
        closingBalance: 30_000,
      }),
    );
    expect(result.credits).toBe(40_000);
    expect(result.debits).toBe(10_000);
    expect(result.status).toBe("balanced");
  });
});

describe("statement arithmetic reconciliation — credit card", () => {
  it("balances with purchases (debits) and payments (credits)", () => {
    // Card: positive debt. Purchases increase debt (debits), payments reduce it (credits).
    const result = statementArithmetic(
      input({
        instrument: "creditCard",
        openingBalance: 10_000,
        closingBalance: 15_000,
        lines: [
          { amountMinor: 10_000, isCredit: false }, // purchase increases debt
          { amountMinor: 5_000, isCredit: true }, // payment reduces debt
        ],
      }),
    );
    expect(result.status).toBe("balanced");
    expect(result.credits).toBe(5_000);
    expect(result.debits).toBe(10_000);
    expect(result.expectedClosing).toBe(15_000);
  });

  it("accounts for fees and interest as debits", () => {
    const result = statementArithmetic(
      input({
        instrument: "creditCard",
        openingBalance: 0,
        closingBalance: 1_000,
        lines: [{ amountMinor: 1_000, isCredit: false }],
      }),
    );
    expect(result.status).toBe("balanced");
    expect(result.expectedClosing).toBe(1_000);
  });

  it("accounts for refunds as credits", () => {
    const result = statementArithmetic(
      input({
        instrument: "creditCard",
        openingBalance: 5_000,
        closingBalance: 3_000,
        lines: [{ amountMinor: 2_000, isCredit: true }],
      }),
    );
    expect(result.status).toBe("balanced");
    expect(result.expectedClosing).toBe(3_000);
  });

  it("reports discrepancy when card closing does not match", () => {
    const result = statementArithmetic(
      input({
        instrument: "creditCard",
        openingBalance: 10_000,
        closingBalance: 20_000,
        lines: [
          { amountMinor: 10_000, isCredit: false },
          { amountMinor: 5_000, isCredit: true },
        ],
      }),
    );
    expect(result.status).toBe("unbalanced");
    expect(result.expectedClosing).toBe(15_000);
    expect(result.difference).toBe(-5_000);
  });
});

describe("statement arithmetic — missing evidence", () => {
  it("is incomplete when opening balance is missing", () => {
    const result = statementArithmetic(input({ openingBalance: null }));
    expect(result.status).toBe("incomplete");
    expect(result.expectedClosing).toBeNull();
    expect(result.difference).toBeNull();
    expect(result.evidence.opening).toBe("missing");
    expect(result.reason).toContain("Opening balance");
  });

  it("is incomplete when closing balance is missing", () => {
    const result = statementArithmetic(input({ closingBalance: null }));
    expect(result.status).toBe("incomplete");
    expect(result.expectedClosing).toBeNull();
    expect(result.evidence.closing).toBe("missing");
    expect(result.reason).toContain("Closing balance");
  });

  it("is incomplete when both balances are missing", () => {
    const result = statementArithmetic(input({ openingBalance: null, closingBalance: null }));
    expect(result.status).toBe("incomplete");
    expect(result.evidence.opening).toBe("missing");
    expect(result.evidence.closing).toBe("missing");
  });

  it("does not fabricate a zero balance when evidence is missing", () => {
    const result = statementArithmetic(input({ closingBalance: null }));
    expect(result.reportedClosing).toBeNull();
    expect(result.status).not.toBe("balanced");
  });
});

describe("statement arithmetic — instrument independence", () => {
  it("reconciles each section independently, never combining accounts", () => {
    const bank = statementArithmetic(
      input({
        sectionId: "section-1",
        instrument: "bank",
        openingBalance: 100_000,
        closingBalance: 115_000,
        lines: [
          { amountMinor: 20_000, isCredit: true },
          { amountMinor: 5_000, isCredit: false },
        ],
      }),
    );
    const card = statementArithmetic(
      input({
        sectionId: "section-2",
        instrument: "creditCard",
        openingBalance: 10_000,
        closingBalance: 15_000,
        lines: [
          { amountMinor: 10_000, isCredit: false },
          { amountMinor: 5_000, isCredit: true },
        ],
      }),
    );
    expect(bank.status).toBe("balanced");
    expect(card.status).toBe("balanced");
    expect(bank.expectedClosing).toBe(115_000);
    expect(card.expectedClosing).toBe(15_000);
  });
});

describe("statement arithmetic — safe integer boundaries", () => {
  it("rejects amounts that overflow the safe integer range when summed", () => {
    expect(() =>
      statementArithmetic(
        input({
          lines: [
            { amountMinor: Number.MAX_SAFE_INTEGER, isCredit: false },
            { amountMinor: 1, isCredit: false },
          ],
        }),
      ),
    ).toThrow();
  });

  it("rejects NaN amounts", () => {
    expect(() =>
      statementArithmetic(input({ lines: [{ amountMinor: NaN, isCredit: false }] })),
    ).toThrow();
  });

  it("rejects Infinity amounts", () => {
    expect(() =>
      statementArithmetic(input({ lines: [{ amountMinor: Infinity, isCredit: false }] })),
    ).toThrow();
  });
});
