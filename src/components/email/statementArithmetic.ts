/**
 * Statement balance arithmetic reconciliation — FI2.12.
 *
 * Reconciles a single statement account section's own arithmetic: reported
 * opening/closing balances against the extracted credits and debits. This is
 * the statement's internal arithmetic only; it is NOT compared against the
 * account's current ledger balance (a historical statement need not match the
 * present balance).
 *
 * Money is integer paise. Credit card balances are positive debt
 * (`Account.balanceMinor`: positive means owed), so debits increase card debt
 * and credits decrease it — the inverse of a bank account. Never fabricates
 * opening or closing balances; missing evidence yields an `incomplete`
 * result rather than zero or a successful reconciliation.
 */
import { assertPaise, sumPaise } from "@/domain/money";
import type { Paise } from "@/domain/money";

export type ArithmeticStatus = "balanced" | "unbalanced" | "incomplete";

export interface StatementArithmeticInput {
  readonly sectionId: string;
  readonly instrument: "bank" | "creditCard" | null;
  readonly openingBalance: Paise | null;
  readonly closingBalance: Paise | null;
  readonly lines: readonly {
    readonly amountMinor: Paise;
    readonly isCredit: boolean;
  }[];
}

export type StatementArithmetic = {
  readonly sectionId: string;
  readonly instrument: "bank" | "creditCard" | null;
  readonly openingBalance: Paise | null;
  readonly reportedClosing: Paise | null;
  readonly credits: Paise;
  readonly debits: Paise;
  readonly expectedClosing: Paise | null;
  readonly difference: Paise | null;
  readonly status: ArithmeticStatus;
  readonly reason: string | null;
  readonly evidence: {
    readonly opening: "available" | "missing";
    readonly closing: "available" | "missing";
  };
};

function checkPaise(value: Paise | null): void {
  if (value !== null) assertPaise(value);
}

/**
 * Reconciles one account section's statement arithmetic.
 *
 * Bank: expectedClosing = opening + credits - debits
 * Credit card (positive debt): expectedClosing = opening + debits - credits
 *
 * difference = expectedClosing - reportedClosing. Zero means balanced.
 */
export function statementArithmetic(input: StatementArithmeticInput): StatementArithmetic {
  const { openingBalance, closingBalance, lines, instrument } = input;

  for (const line of lines) {
    assertPaise(line.amountMinor);
  }
  checkPaise(openingBalance);
  checkPaise(closingBalance);

  const credits = sumPaise(lines.filter((line) => line.isCredit).map((line) => line.amountMinor));
  const debits = sumPaise(lines.filter((line) => !line.isCredit).map((line) => line.amountMinor));

  const openingMissing = openingBalance === null;
  const closingMissing = closingBalance === null;
  if (openingMissing || closingMissing) {
    return {
      sectionId: input.sectionId,
      instrument,
      openingBalance,
      reportedClosing: closingBalance,
      credits,
      debits,
      expectedClosing: null,
      difference: null,
      status: "incomplete",
      reason:
        openingMissing && closingMissing
          ? "Opening and closing balances are not reliably attributable to this section."
          : openingMissing
            ? "Opening balance is not reliably attributable to this section."
            : "Closing balance is not reliably attributable to this section.",
      evidence: {
        opening: openingMissing ? "missing" : "available",
        closing: closingMissing ? "missing" : "available",
      },
    };
  }

  // Bank: credits add to the balance, debits reduce it.
  // Credit card: balance is positive debt; debits increase debt, credits reduce it.
  const change = instrument === "creditCard" ? debits - credits : credits - debits;
  const expectedClosing = openingBalance + change;
  const difference = expectedClosing - closingBalance;

  return {
    sectionId: input.sectionId,
    instrument,
    openingBalance,
    reportedClosing: closingBalance,
    credits,
    debits,
    expectedClosing,
    difference,
    status: difference === 0 ? "balanced" : "unbalanced",
    reason:
      difference === 0
        ? null
        : "Extracted statement movements do not reconcile the reported closing balance.",
    evidence: { opening: "available", closing: "available" },
  };
}
