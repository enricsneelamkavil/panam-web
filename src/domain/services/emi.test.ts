import { describe, expect, it } from "vitest";

import {
  emiPaidCount,
  emiRemainingAmountMinor,
  generateEmiInstallments,
  markEmiInstallmentPaid,
  markEmiInstallmentUnpaid,
} from "./emi";
import {
  firstUnpaidInstallment,
  generateLoanInstallments,
  loanPaidCount,
  loanRemainingAmountMinor,
  markLoanInstallmentPaid,
  markLoanInstallmentUnpaid,
} from "./loan";
import {
  creditCardEmi,
  emiInstallment,
  loan,
  loanInstallment,
  transaction,
} from "../testing/factories";

describe("EMI schedule", () => {
  it("generates tenureMonths rows from a month-end start", () => {
    const emi = creditCardEmi({
      id: "emi",
      tenureMonths: 4,
      monthlyAmountMinor: 10_000,
      startDate: "2026-01-31",
    });
    const drafts = generateEmiInstallments(emi);
    expect(drafts).toHaveLength(4);
    expect(drafts.map((draft) => draft.dueDate)).toEqual([
      "2026-01-31",
      "2026-02-28",
      "2026-03-31",
      "2026-04-30",
    ]);
    expect(drafts.map((draft) => draft.installmentNumber)).toEqual([1, 2, 3, 4]);
    expect(drafts.every((draft) => draft.amountMinor === 10_000)).toBe(true);
  });

  it("returns no rows for an invalid tenure", () => {
    expect(generateEmiInstallments(creditCardEmi({ tenureMonths: 0 }))).toHaveLength(0);
  });

  it("computes paid count and remaining amount", () => {
    const emi = creditCardEmi({ tenureMonths: 12, monthlyAmountMinor: 10_000 });
    const installments = [
      emiInstallment({ isPaid: true }),
      emiInstallment({ isPaid: true }),
      emiInstallment({ isPaid: false }),
    ];
    expect(emiPaidCount(installments)).toBe(2);
    expect(emiRemainingAmountMinor(emi, installments)).toBe(100_000);
  });

  it("marks paid with an expense on the card and reverses on unpay", () => {
    const emi = creditCardEmi({ id: "emi", accountId: "card", tenureMonths: 3 });
    const installment = emiInstallment({ parentId: emi.id, installmentNumber: 2 });
    const paid = markEmiInstallmentPaid({
      emi,
      installment,
      actualAmountMinor: 9_500,
      today: "2026-12-15",
      occurredAt: 1_700_000_000_000,
      categoryId: "cc-bill",
    });
    expect(paid.ok).toBe(true);
    if (!paid.ok) return;
    expect(paid.value.transaction.type).toBe("expense");
    expect(paid.value.transaction.accountId).toBe("card");
    expect(paid.value.transaction.categoryId).toBe("cc-bill");
    expect(paid.value.transaction.note).toContain("EMI 2/3");
    expect(paid.value.event.type).toBe("emi");

    const linked = transaction({ id: "linked", amountMinor: 9_500 });
    const unpaid = markEmiInstallmentUnpaid(paid.value.installment, linked);
    expect(unpaid.installment.isPaid).toBe(false);
    expect(unpaid.installment.paidDate).toBeUndefined();
    expect(unpaid.reverseTransactionId).toBe("linked");
  });

  it("rejects non-positive payments", () => {
    expect(
      markEmiInstallmentPaid({
        emi: creditCardEmi(),
        installment: emiInstallment(),
        actualAmountMinor: 0,
        today: "2026-12-15",
        occurredAt: 0,
      }).ok,
    ).toBe(false);
  });
});

describe("loan schedule", () => {
  it("generates tenureMonths rows and computes remaining", () => {
    const parent = loan({ id: "loan", tenureMonths: 60, emiAmountMinor: 10_000 });
    const drafts = generateLoanInstallments(parent);
    expect(drafts).toHaveLength(60);
    expect(drafts[0]?.dueDate).toBe("2026-01-31");
    expect(drafts[1]?.dueDate).toBe("2026-02-28");
    expect(loanPaidCount([loanInstallment({ isPaid: true })])).toBe(1);
    expect(loanRemainingAmountMinor(parent, [loanInstallment({ isPaid: true })])).toBe(590_000);
  });

  it("marks paid with an expense from the loan account", () => {
    const parent = loan({ id: "loan", accountId: "bank", tenureMonths: 60 });
    const result = markLoanInstallmentPaid({
      loan: parent,
      installment: loanInstallment({ parentId: parent.id, installmentNumber: 1 }),
      actualAmountMinor: 10_000,
      today: "2026-12-15",
      occurredAt: 0,
      categoryId: "lent",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.transaction.type).toBe("expense");
    expect(result.value.transaction.accountId).toBe("bank");
    expect(result.value.event.type).toBe("loan");
  });

  it("reverses on unpay", () => {
    const unpaid = markLoanInstallmentUnpaid(
      loanInstallment({ isPaid: true, paidDate: "2026-12-01" }),
      undefined,
    );
    expect(unpaid.installment.isPaid).toBe(false);
    expect(unpaid.reverseTransactionId).toBeNull();
    expect(unpaid.reverseAmountMinor).toBe(10_000);
  });

  it("reports the linked transaction and paid date to reverse", () => {
    const linked = transaction({ id: "linked", amountMinor: 12_345 });
    const unpaid = markLoanInstallmentUnpaid(
      loanInstallment({ isPaid: true, paidDate: "2026-12-03" }),
      linked,
    );
    expect(unpaid.reverseTransactionId).toBe("linked");
    expect(unpaid.reverseLocalDate).toBe("2026-12-03");
    expect(unpaid.reverseAmountMinor).toBe(12_345);
  });

  it("finds the earliest unpaid installment", () => {
    expect(
      firstUnpaidInstallment([
        loanInstallment({ installmentNumber: 3 }),
        loanInstallment({ installmentNumber: 1, isPaid: true }),
        loanInstallment({ installmentNumber: 2 }),
      ])?.installmentNumber,
    ).toBe(2);
    expect(firstUnpaidInstallment([loanInstallment({ isPaid: true })])).toBeUndefined();
  });

  it("rejects a non-positive loan payment", () => {
    expect(
      markLoanInstallmentPaid({
        loan: loan(),
        installment: loanInstallment(),
        actualAmountMinor: -1,
        today: "2026-12-15",
        occurredAt: 0,
      }).ok,
    ).toBe(false);
  });
});
