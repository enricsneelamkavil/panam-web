import { describe, expect, it } from "vitest";
import { withTestDatabase } from "@/data/testing/harness";
import { createRepoContext } from "./run";
import { accountsRepository } from "./accounts";
import { loansRepository, loanInstallmentsRepository } from "./loans";
import { createLoanWithSchedule, deleteLoan, updateLoanPreservingPaid } from "./loan-commands";
import { recordLoanInstallmentPayment, reverseLoanInstallmentPayment } from "./linked-payments";
import { loanPaidCount, loanRemainingAmountMinor } from "@/domain/services/loan";
import { upcomingDueItems } from "@/domain/services/dues";

describe("FP-7 loans", () => {
  it("create + upfront schedule + no auto disbursement + paid/unpaid + no duplicate + delete + history", async () => {
    await withTestDatabase(async (db) => {
      const ctx = createRepoContext(db, { deviceId: "t", now: () => 1_772_000_000_000 });
      const accounts = accountsRepository(ctx);
      const bank = await accounts.create({ name: "Bank", type: "bank", balanceMinor: 100_000 });
      const created = await createLoanWithSchedule(ctx, {
        name: "Car",
        principalAmountMinor: 120_000,
        emiAmountMinor: 10_000,
        tenureMonths: 12,
        startDate: "2026-01-01",
        accountId: bank.id,
        interestRate: 5,
      });
      expect(created.ok).toBe(true);
      if (!created.ok) return;
      const id = created.value.loan.id;
      expect(created.value.installments).toBe(12);
      // no loan-disbursement transaction; principal no move; interest informational
      expect((await accounts.get(bank.id))!.balanceMinor).toBe(100_000);
      expect(await db.transactions.count()).toBe(0);
      const instRepo = loanInstallmentsRepository(ctx);
      const loanRepo = loansRepository(ctx);
      const inst = await instRepo.listByParent(id);
      expect(inst.length).toBe(12);
      const loan = (await loanRepo.get(id))!;
      expect(loan.interestRate).toBe(5);
      const before = (await accounts.get(bank.id))!.balanceMinor;
      const paid = await recordLoanInstallmentPayment(ctx, {
        loan,
        installmentId: inst[0]!.id,
        actualAmountMinor: 10_000,
        today: "2026-01-01",
        occurredAt: 1_772_000_000_000,
      });
      expect(paid.ok).toBe(true);
      expect((await accounts.get(bank.id))!.balanceMinor).toBe(before - 10_000);
      expect((await instRepo.get(inst[0]!.id))?.linkedTransactionId).toBeTruthy();
      // duplicate no-op
      const dup = await recordLoanInstallmentPayment(ctx, {
        loan,
        installmentId: inst[0]!.id,
        actualAmountMinor: 10_000,
        today: "2026-01-01",
        occurredAt: 1_772_000_000_000,
      });
      expect(dup.ok && dup.value.status).toBe("already-paid");
      expect((await accounts.get(bank.id))!.balanceMinor).toBe(before - 10_000);
      // remaining
      let insts = await instRepo.listByParent(id);
      expect(loanPaidCount(insts)).toBe(1);
      expect(loanRemainingAmountMinor(loan, insts)).toBe(110_000);
      // unpaid reverse once
      const un = await reverseLoanInstallmentPayment(ctx, inst[0]!.id);
      expect(un.ok && un.value.status).toBe("reversed");
      expect((await accounts.get(bank.id))!.balanceMinor).toBe(before);
      const un2 = await reverseLoanInstallmentPayment(ctx, inst[0]!.id);
      expect(un2.ok && un2.value.status).toBe("not-paid");
      // edit preserves paid history
      await recordLoanInstallmentPayment(ctx, {
        loan,
        installmentId: inst[1]!.id,
        actualAmountMinor: 10_000,
        today: "2026-02-01",
        occurredAt: 1_772_000_000_000,
      });
      await updateLoanPreservingPaid(ctx, id, { name: "Car2" });
      insts = await instRepo.listByParent(id);
      expect(insts.filter((i) => i.isPaid).length).toBe(1);
      // dues/outlook D-09 includes loans
      const dues = upcomingDueItems(
        {
          recurringOccurrences: [],
          recurringPayments: [],
          investmentOccurrences: [],
          investments: [],
          emiInstallments: [],
          emis: [],
          loanInstallments: insts,
          loans: [(await loanRepo.get(id))!],
        },
        "2026-02-01",
        30,
      );
      expect(dues.some((d) => d.source === "loan")).toBe(true);
      // delete cascades; linked transactions independent
      const txCount = await db.transactions.count();
      await deleteLoan(ctx, id);
      expect(await instRepo.listByParent(id)).toHaveLength(0);
      expect(await db.transactions.count()).toBe(txCount);
      expect(await db.loans.count()).toBe(0);
    });
  });
});
