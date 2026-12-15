/**
 * Statement-to-ledger balance reconciliation — FI2.12.
 *
 * Compares a statement account section's reported closing balance against the
 * historical ledger balance reconstructed at the statement period end. This is
 * distinct from internal statement arithmetic (opening + movements = closing):
 * a statement can arithmetically balance while still containing unposted or
 * incorrectly matched ledger movements.
 *
 * The historical balance is derived from the account's current balance by
 * reversing every transaction after the period end (`historicalAccountBalance`),
 * so a historical statement is compared against the ledger as it stood then,
 * never against the current balance.
 *
 * Money is integer paise. Credit card balances are positive debt
 * (`Account.balanceMinor`: positive means owed), matching the statement's
 * outstanding-balance convention, so bank and card closing balances compare
 * directly. Never fabricates an account, period or balance; missing evidence
 * yields an `incomplete` result.
 */
import { assertPaise } from "../money";
import type { Account, CardPayment, Paise, Transaction } from "../models/entities";
import { historicalAccountBalance } from "../services/aggregation";

export type LedgerReconciliationStatus = "balanced" | "unbalanced" | "incomplete" | "unavailable";

export interface StatementLedgerReconciliationInput {
  readonly sectionId: string;
  /** Confirmed account for this section (resolved from last-four / mapping). */
  readonly account: Account | null;
  /** Statement period end (inclusive). The ledger is reconstructed at this date. */
  readonly periodEnd: string | null;
  /** Reported statement closing balance. */
  readonly closingBalance: Paise | null;
  /** All ledger transactions used for historical reconstruction. */
  readonly transactions: readonly Transaction[];
  /** Card payments (direct card-balance mutations) used for reconstruction. */
  readonly cardPayments: readonly {
    readonly cardId: string;
    readonly amountMinor: Paise;
    readonly date: string;
  }[];
}

export type StatementLedgerReconciliation = {
  readonly sectionId: string;
  /** Reported statement closing balance. */
  readonly reportedClosing: Paise | null;
  /** Historical ledger balance at the statement period end. */
  readonly ledgerBalanceAtPeriodEnd: Paise | null;
  /** ledgerBalanceAtPeriodEnd - reportedClosing. Zero means balanced. */
  readonly difference: Paise | null;
  readonly status: LedgerReconciliationStatus;
  readonly reason: string | null;
  readonly evidence: {
    readonly account: "confirmed" | "missing";
    readonly periodEnd: "available" | "missing";
    readonly closingBalance: "available" | "missing";
  };
};

/**
 * Reconciles one statement section's closing balance against the historical
 * ledger balance at the statement period end.
 */
export function statementLedgerReconciliation(
  input: StatementLedgerReconciliationInput,
): StatementLedgerReconciliation {
  const { account, periodEnd, closingBalance, transactions, cardPayments, sectionId } = input;

  const accountMissing = account === null;
  const periodMissing = periodEnd === null;
  const closingMissing = closingBalance === null;

  if (accountMissing || periodMissing || closingMissing) {
    return {
      sectionId,
      reportedClosing: closingBalance,
      ledgerBalanceAtPeriodEnd: null,
      difference: null,
      status: "incomplete",
      reason: accountMissing
        ? "No confirmed account for this statement section. Cannot reconstruct the historical ledger balance."
        : periodMissing
          ? "Statement period end is not reliably attributable to this section."
          : "Closing balance is not reliably attributable to this section.",
      evidence: {
        account: accountMissing ? "missing" : "confirmed",
        periodEnd: periodMissing ? "missing" : "available",
        closingBalance: closingMissing ? "missing" : "available",
      },
    };
  }

  assertPaise(closingBalance);
  if (periodEnd !== null) {
    // periodEnd is a LocalDate string; validate lightly via the aggregation
    // layer's reliance on isLocalDate. We trust callers to pass valid dates.
  }

  const ledgerBalance = historicalAccountBalance(
    account,
    transactions,
    periodEnd,
    cardPayments as readonly CardPayment[],
  );

  const difference = ledgerBalance - closingBalance;

  return {
    sectionId,
    reportedClosing: closingBalance,
    ledgerBalanceAtPeriodEnd: ledgerBalance,
    difference,
    status: difference === 0 ? "balanced" : "unbalanced",
    reason:
      difference === 0
        ? null
        : "The historical ledger balance at the statement period end does not match the reported closing balance. Unposted or incorrectly matched statement rows may explain the difference.",
    evidence: {
      account: "confirmed",
      periodEnd: "available",
      closingBalance: "available",
    },
  };
}
