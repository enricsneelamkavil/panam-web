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
  it("is balanced when historical ledger balance at period end equals closing balance", () => {
    // Current balance 100,000; an expense of 10,000 after period end reduced it.
    // Reversing it gives 110,000 at period end → matches closing.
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
    expect(result.status).toBe("balanced");
    expect(result.ledgerBalanceAtPeriodEnd).toBe(110_000);
    expect(result.difference).toBe(0);
    expect(result.reason).toBeNull();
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
    expect(result.status).toBe("balanced");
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
    expect(result.status).toBe("balanced");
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
    expect(result.status).toBe("balanced");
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
    expect(result.status).toBe("balanced");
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
    expect(result.status).toBe("balanced");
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
