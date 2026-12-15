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
 *
 * A zero difference means the reported closing balance agrees with the
 * historical ledger balance at period end (`balanceAgreed`). It does NOT
 * authorize a fully reconciled status: this function only compares balances
 * and cannot establish row-level reconciliation (that every statement row has
 * a matching posted ledger transaction). Balance agreement can be coincidental
 * when statement movements are missing from the ledger. Callers must not
 * present `balanceAgreed` as "fully reconciled".
 */
import { assertPaise } from "../money";
import type { Account, CardPayment, Paise, Transaction } from "../models/entities";
import { historicalAccountBalance } from "../services/aggregation";
import { toLocalDate } from "../dates";

export type LedgerReconciliationStatus =
  | "balanced"
  | "balanceAgreed"
  | "unbalanced"
  | "incomplete"
  | "unavailable";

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

  // Account creation chronology: an account created after the statement period
  // end cannot have a meaningful historical balance at period end.
  if (periodEnd !== null && toLocalDate(account.createdAt) > periodEnd) {
    return {
      sectionId,
      reportedClosing: closingBalance,
      ledgerBalanceAtPeriodEnd: null,
      difference: null,
      status: "incomplete",
      reason:
        "The account was created after the statement period end, so no reliable historical balance exists at period end.",
      evidence: {
        account: "confirmed",
        periodEnd: "available",
        closingBalance: "available",
      },
    };
  }

  const ledgerBalance = historicalAccountBalance(
    account,
    transactions,
    periodEnd,
    cardPayments as readonly CardPayment[],
  );

  let safeLedgerBalance: Paise;
  try {
    safeLedgerBalance = ledgerBalance;
    assertPaise(safeLedgerBalance);
  } catch {
    return {
      sectionId,
      reportedClosing: closingBalance,
      ledgerBalanceAtPeriodEnd: null,
      difference: null,
      status: "incomplete",
      reason:
        "The historical ledger balance at period end is not a reliable integer paise amount. Unsafe arithmetic was detected.",
      evidence: {
        account: "confirmed",
        periodEnd: "available",
        closingBalance: "available",
      },
    };
  }

  const difference = safeLedgerBalance - closingBalance;
  let safeDifference: Paise;
  try {
    safeDifference = difference;
    assertPaise(safeDifference);
  } catch {
    return {
      sectionId,
      reportedClosing: closingBalance,
      ledgerBalanceAtPeriodEnd: null,
      difference: null,
      status: "incomplete",
      reason:
        "The balance difference at period end is not a reliable integer paise amount. Unsafe arithmetic was detected.",
      evidence: {
        account: "confirmed",
        periodEnd: "available",
        closingBalance: "available",
      },
    };
  }

  return {
    sectionId,
    reportedClosing: closingBalance,
    ledgerBalanceAtPeriodEnd: safeLedgerBalance,
    difference: safeDifference,
    status: safeDifference === 0 ? "balanceAgreed" : "unbalanced",
    reason:
      safeDifference === 0
        ? "The reported closing balance agrees with the historical ledger balance at the statement period end. This is balance agreement only; it does not confirm that every statement row has a matching posted ledger transaction."
        : "The historical ledger balance at the statement period end does not match the reported closing balance. Unposted or incorrectly matched statement rows may explain the difference.",
    evidence: {
      account: "confirmed",
      periodEnd: "available",
      closingBalance: "available",
    },
  };
}
