import { describe, expect, it } from "vitest";

import {
  projectCardPayment,
  projectEmiInstallment,
  projectInvestmentOccurrence,
  projectLendingEntry,
  projectLoanInstallment,
  projectRecurringOccurrence,
  projectTransaction,
} from "./projector";
import {
  cardPayment,
  creditCardEmi,
  emiInstallment,
  investment,
  investmentOccurrence,
  lendingEntry,
  loan,
  loanInstallment,
  recurringOccurrence,
  recurringPayment,
  transaction,
} from "../testing/factories";

describe("transaction projection", () => {
  it("maps every transaction type to the verified iOS event type", () => {
    const cases = [
      ["income", "income"],
      ["expense", "expense"],
      ["selfTransfer", "transfer"],
      ["refund", "refund"],
      ["cashWithdrawal", "cashWithdrawal"],
      ["interest", "interest"],
      ["dividend", "dividend"],
      ["taxAndFee", "taxAndFee"],
      ["adjustment", "adjustment"],
    ] as const;
    for (const [type, eventType] of cases) {
      expect(projectTransaction(transaction({ type })).type).toBe(eventType);
    }
  });

  it("uses splitExpense for a split expense, even on a card", () => {
    expect(projectTransaction(transaction({ type: "expense", isSplit: true })).type).toBe(
      "splitExpense",
    );
    expect(projectTransaction(transaction({ type: "expense", accountId: "card" })).type).toBe(
      "expense",
    );
  });

  it("copies source identity and searchable tokens", () => {
    const source = transaction({
      id: "tx",
      note: "Coffee at Blue Tokai",
      merchantName: "Blue Tokai",
    });
    const event = projectTransaction(source);
    expect(event.sourceType).toBe("transaction");
    expect(event.sourceId).toBe("tx");
    expect(event.tokens).toContain("coffee");
    expect(event.tokens).toContain("tokai");
  });
});

describe("recurring projection", () => {
  const occurrence = recurringOccurrence({ id: "occ", dueDate: "2026-12-01" });

  it("prefers the income flag over every other label", () => {
    const payment = recurringPayment({ isIncome: true, isSubscription: true });
    expect(projectRecurringOccurrence(payment, occurrence, "Health Insurance").type).toBe("income");
  });

  it("detects insurance by category name, then subscriptions", () => {
    expect(projectRecurringOccurrence(recurringPayment(), occurrence, "Car Insurance").type).toBe(
      "insurancePremium",
    );
    expect(
      projectRecurringOccurrence(recurringPayment({ isSubscription: true }), occurrence).type,
    ).toBe("subscription");
    expect(projectRecurringOccurrence(recurringPayment(), occurrence).type).toBe("expense");
  });

  it("uses actual amount and paid date when present", () => {
    const paid = { ...occurrence, isPaid: true, paidDate: "2026-12-05", actualAmountMinor: 123 };
    const event = projectRecurringOccurrence(recurringPayment(), paid);
    expect(event.amountMinor).toBe(123);
    expect(event.localDate).toBe("2026-12-05");
  });
});

it("projects an investment contribution", () => {
  const holding = investment({ name: "Nifty 50" });
  const event = projectInvestmentOccurrence(
    holding,
    investmentOccurrence({ id: "occ", isContributed: true, actualAmountMinor: 5000 }),
  );
  expect(event.type).toBe("investment");
  expect(event.amountMinor).toBe(5000);
  expect(event.sourceId).toBe("occ");
});

describe("lending projection", () => {
  it("collapses repayment direction into lending/borrowing", () => {
    expect(projectLendingEntry(lendingEntry({ kind: "lent" })).type).toBe("lending");
    expect(projectLendingEntry(lendingEntry({ kind: "repaymentReceived" })).type).toBe("lending");
    expect(projectLendingEntry(lendingEntry({ kind: "borrowed" })).type).toBe("borrowing");
    expect(projectLendingEntry(lendingEntry({ kind: "repaymentMade" })).type).toBe("borrowing");
  });
});

it("projects EMI and loan installments", () => {
  expect(
    projectEmiInstallment(creditCardEmi({ name: "Phone" }), emiInstallment({ id: "i" })).type,
  ).toBe("emi");
  expect(projectLoanInstallment(loan({ name: "Car" }), loanInstallment({ id: "l" })).type).toBe(
    "loan",
  );
});

it("projects card payments and keeps both account sides", () => {
  const bill = cardPayment({
    type: "billPayment",
    cardId: "card",
    sourceAccountId: "bank",
  });
  expect(projectCardPayment(bill)).toMatchObject({
    type: "creditCardPayment",
    accountId: "bank",
    toAccountId: "card",
  });
  expect(projectCardPayment(cardPayment({ type: "cashAdvance" })).type).toBe("cashWithdrawal");
});
