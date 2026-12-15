import { describe, expect, it } from "vitest";

import { transaction } from "../testing/factories";
import {
  statementLedgerReconciliation,
  type StatementLedgerReconciliationInput,
} from "./statementLedgerReconciliation";

function input(
  overrides: Partial<StatementLedgerReconciliationInput> = {},
): StatementLedgerReconciliationInput {
  return {
    sectionId: "section-1",
    account: {
      id: "acc-1",
      name: "Savings",
      type: "bank",
      balanceMinor: 100_000,
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_000_000,
      deviceId: "test",
    },
    periodEnd: "2026-12-10",
    closingBalance: 110_000,
    transactions: [],
    cardPayments: [],
    ...overrides,
  };
}

describe("statement-to-ledger reconciliation", () => {
  it("agrees on balance when historical ledger balance at period end equals closing balance", () => {
    // Current balance 100,000; an expense of 10,000 after period end reduced it.
    // Reversing it gives 110,000 at period end → matches closing.
    // Zero difference = balance agreement only, not full row-level reconciliation.
    const result = statementLedgerReconciliation(
      input({
        transactions: [
          transaction({
            id: "tx-1",
            type: "expense",
            amountMinor: 10_000,
            localDate: "2026-12-15",
            accountId: "acc-1",
          }),
        ],
      }),
    );
    expect(result.status).toBe("balanceAgreed");
    expect(result.ledgerBalanceAtPeriodEnd).toBe(110_000);
    expect(result.difference).toBe(0);
    expect(result.reason).not.toBeNull();
    expect(result.reason).toContain("balance agreement");
  });

  it("reports a positive difference when ledger balance exceeds reported closing", () => {
    const result = statementLedgerReconciliation(
      input({
        closingBalance: 100_000,
        transactions: [
          transaction({
            id: "tx-1",
            type: "expense",
            amountMinor: 10_000,
            localDate: "2026-12-15",
            accountId: "acc-1",
          }),
        ],
      }),
    );
    expect(result.status).toBe("unbalanced");
    expect(result.ledgerBalanceAtPeriodEnd).toBe(110_000);
    expect(result.difference).toBe(10_000);
    expect(result.reason).not.toBeNull();
  });

  it("reports a negative difference when reported closing exceeds ledger balance", () => {
    const result = statementLedgerReconciliation(
      input({
        closingBalance: 120_000,
        transactions: [
          transaction({
            id: "tx-1",
            type: "expense",
            amountMinor: 10_000,
            localDate: "2026-12-15",
            accountId: "acc-1",
          }),
        ],
      }),
    );
    expect(result.status).toBe("unbalanced");
    expect(result.difference).toBe(-10_000);
  });

  it("reverses income-like credits after period end correctly", () => {
    // Current balance 100,000; an income of 20,000 after period end increased it.
    // Reversing: 100,000 - 20,000 = 80,000 at period end.
    const result = statementLedgerReconciliation(
      input({
        closingBalance: 80_000,
        transactions: [
          transaction({
            id: "tx-1",
            type: "income",
            amountMinor: 20_000,
            localDate: "2026-12-15",
            accountId: "acc-1",
          }),
        ],
      }),
    );
    expect(result.status).toBe("balanceAgreed");
    expect(result.ledgerBalanceAtPeriodEnd).toBe(80_000);
  });

  it("does not reverse transactions on or before the period end", () => {
    const result = statementLedgerReconciliation(
      input({
        closingBalance: 100_000,
        transactions: [
          transaction({
            id: "tx-1",
            type: "expense",
            amountMinor: 10_000,
            localDate: "2026-12-10",
            accountId: "acc-1",
          }),
        ],
      }),
    );
    expect(result.status).toBe("balanceAgreed");
    expect(result.ledgerBalanceAtPeriodEnd).toBe(100_000);
  });
});

describe("statement-to-ledger reconciliation — credit card", () => {
  it("reconciles card debt with purchases after period end", () => {
    // Card: positive debt. Current debt 50,000. A purchase of 5,000 after period
    // end increased debt. Reversing: 50,000 - 5,000 = 45,000 at period end.
    const result = statementLedgerReconciliation(
      input({
        account: {
          id: "card-1",
          name: "Credit Card",
          type: "creditCard",
          balanceMinor: 50_000,
          createdAt: 1_700_000_000_000,
          updatedAt: 1_700_000_000_000,
          deviceId: "test",
        },
        closingBalance: 45_000,
        transactions: [
          transaction({
            id: "tx-1",
            type: "expense",
            amountMinor: 5_000,
            localDate: "2026-12-15",
            accountId: "card-1",
          }),
        ],
      }),
    );
    expect(result.status).toBe("balanceAgreed");
    expect(result.ledgerBalanceAtPeriodEnd).toBe(45_000);
  });

  it("reconciles card payments (credits) after period end", () => {
    // Card: positive debt. Current debt 40,000. A payment of 10,000 after period
    // end reduced debt. Reversing: 40,000 + 10,000 = 50,000 at period end.
    const result = statementLedgerReconciliation(
      input({
        account: {
          id: "card-1",
          name: "Credit Card",
          type: "creditCard",
          balanceMinor: 40_000,
          createdAt: 1_700_000_000_000,
          updatedAt: 1_700_000_000_000,
          deviceId: "test",
        },
        closingBalance: 50_000,
        transactions: [
          transaction({
            id: "tx-1",
            type: "income",
            amountMinor: 10_000,
            localDate: "2026-12-15",
            accountId: "card-1",
          }),
        ],
      }),
    );
    expect(result.status).toBe("balanceAgreed");
    expect(result.ledgerBalanceAtPeriodEnd).toBe(50_000);
  });
});

describe("statement-to-ledger reconciliation — missing evidence", () => {
  it("is incomplete with no confirmed account", () => {
    const result = statementLedgerReconciliation(input({ account: null }));
    expect(result.status).toBe("incomplete");
    expect(result.ledgerBalanceAtPeriodEnd).toBeNull();
    expect(result.difference).toBeNull();
    expect(result.evidence.account).toBe("missing");
    expect(result.reason).toContain("confirmed account");
  });

  it("is incomplete with no period end", () => {
    const result = statementLedgerReconciliation(input({ periodEnd: null }));
    expect(result.status).toBe("incomplete");
    expect(result.evidence.periodEnd).toBe("missing");
    expect(result.reason).toContain("period end");
  });

  it("is incomplete with no closing balance", () => {
    const result = statementLedgerReconciliation(input({ closingBalance: null }));
    expect(result.status).toBe("incomplete");
    expect(result.evidence.closingBalance).toBe("missing");
    expect(result.reason).toContain("Closing balance");
  });

  it("does not fabricate a zero balance when evidence is missing", () => {
    const result = statementLedgerReconciliation(input({ account: null }));
    expect(result.reportedClosing).toBe(110_000);
    expect(result.status).not.toBe("balanced");
  });
});

describe("statement-to-ledger reconciliation — historical period vs current balance", () => {
  it("does not compare against the current account balance", () => {
    // Current balance is 200,000 but a large post-period transaction means the
    // historical balance at period end was 300,000. The statement closing of
    // 300,000 should reconcile even though it differs from the current balance.
    const result = statementLedgerReconciliation(
      input({
        account: {
          id: "acc-1",
          name: "Savings",
          type: "bank",
          balanceMinor: 200_000,
          createdAt: 1_700_000_000_000,
          updatedAt: 1_700_000_000_000,
          deviceId: "test",
        },
        closingBalance: 300_000,
        transactions: [
          transaction({
            id: "tx-1",
            type: "expense",
            amountMinor: 100_000,
            localDate: "2026-12-20",
            accountId: "acc-1",
          }),
        ],
      }),
    );
    expect(result.status).toBe("balanceAgreed");
    expect(result.ledgerBalanceAtPeriodEnd).toBe(300_000);
    expect(result.difference).toBe(0);
  });
});

describe("statement-to-ledger reconciliation — multiple movements", () => {
  it("reverses multiple post-period transactions of mixed types", () => {
    const result = statementLedgerReconciliation(
      input({
        closingBalance: 95_000,
        transactions: [
          transaction({
            id: "tx-1",
            type: "expense",
            amountMinor: 10_000,
            localDate: "2026-12-15",
            accountId: "acc-1",
          }),
          transaction({
            id: "tx-2",
            type: "income",
            amountMinor: 25_000,
            localDate: "2026-12-18",
            accountId: "acc-1",
          }),
          transaction({
            id: "tx-3",
            type: "expense",
            amountMinor: 5_000,
            localDate: "2026-12-22",
            accountId: "acc-1",
          }),
        ],
      }),
    );
    // Current 100,000. Reverse: +10,000 (expense), -25,000 (income), +5,000 (expense)
    // = 100,000 + 10,000 - 25,000 + 5,000 = 90,000. Closing is 95,000 → diff -5,000.
    expect(result.ledgerBalanceAtPeriodEnd).toBe(90_000);
    expect(result.difference).toBe(-5_000);
    expect(result.status).toBe("unbalanced");
  });
});

describe("statement-to-ledger reconciliation — zero difference is balance agreement only", () => {
  it("does not authorize fully reconciled when statement movements are missing from ledger", () => {
    // Opening balance 2,000,000. Statement credit 1,000,000 and debit 1,000,000
    // are internally balanced (2,000,000 + 1,000,000 - 1,000,000 = 2,000,000),
    // but both movements are missing from the Panam ledger (no transactions).
    // Historical ledger balance at period end is also 2,000,000 (nothing to
    // reverse), so difference is zero — yet this is balance agreement only,
    // not full row-level reconciliation.
    const result = statementLedgerReconciliation(
      input({
        account: {
          id: "acc-1",
          name: "Savings",
          type: "bank",
          balanceMinor: 2_000_000,
          createdAt: 1_700_000_000_000,
          updatedAt: 1_700_000_000_000,
          deviceId: "test",
        },
        periodEnd: "2026-12-31",
        closingBalance: 2_000_000,
        transactions: [],
      }),
    );
    expect(result.ledgerBalanceAtPeriodEnd).toBe(2_000_000);
    expect(result.reportedClosing).toBe(2_000_000);
    expect(result.difference).toBe(0);
    // Balance agreement, NOT "balanced" / fully reconciled.
    expect(result.status).toBe("balanceAgreed");
    expect(result.status).not.toBe("balanced");
    expect(result.reason).not.toBeNull();
    expect(result.reason).toContain("balance agreement");
    expect(result.reason).toContain("matching posted ledger transaction");
  });
});

describe("statement-to-ledger reconciliation — unsafe integer arithmetic", () => {
  it("rejects unsafe ledger balance from historical reconstruction", () => {
    const result = statementLedgerReconciliation(
      input({
        account: {
          id: "acc-1",
          name: "Savings",
          type: "bank",
          balanceMinor: Number.MAX_SAFE_INTEGER,
          createdAt: 1_700_000_000_000,
          updatedAt: 1_700_000_000_000,
          deviceId: "test",
        },
        closingBalance: 1,
        transactions: [
          transaction({
            id: "tx-1",
            type: "expense",
            amountMinor: 1,
            localDate: "2026-12-15",
            accountId: "acc-1",
          }),
        ],
      }),
    );
    // Reversing 1 from MAX_SAFE_INTEGER gives MAX_SAFE_INTEGER + 1, which is
    // not a safe integer → rejected.
    expect(result.status).toBe("incomplete");
    expect(result.difference).toBeNull();
  });

  it("rejects NaN closing balance", () => {
    expect(() =>
      statementLedgerReconciliation(input({ closingBalance: NaN as unknown as number })),
    ).toThrow();
  });

  it("rejects Infinity closing balance", () => {
    expect(() =>
      statementLedgerReconciliation(
        input({ closingBalance: Infinity as unknown as number }),
      ),
    ).toThrow();
  });
});

describe("statement-to-ledger reconciliation — account creation chronology", () => {
  it("treats an account created after the period end as having no reliable historical balance", () => {
    // Account created after the statement period end cannot have a meaningful
    // balance at period end; historicalAccountBalance starts from current
    // balance which would be meaningless. Missing reliable historical evidence
    // yields incomplete.
    const result = statementLedgerReconciliation(
      input({
        account: {
          id: "acc-1",
          name: "Savings",
          type: "bank",
          balanceMinor: 100_000,
          createdAt: new Date("2027-01-01").getTime(), // after period end
          updatedAt: new Date("2027-01-01").getTime(),
          deviceId: "test",
        },
        periodEnd: "2026-12-31",
        closingBalance: 100_000,
        transactions: [],
      }),
    );
    expect(result.status).toBe("incomplete");
    expect(result.difference).toBeNull();
    expect(result.reason).toContain("created after");
  });
});
