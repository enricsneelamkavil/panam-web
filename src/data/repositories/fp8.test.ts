import { describe, expect, it } from "vitest";
import { withTestDatabase } from "@/data/testing/harness";
import { createRepoContext } from "./run";
import { accountsRepository } from "./accounts";
import { categoriesRepository } from "./categories";
import { investmentsRepository, investmentOccurrencesRepository } from "./investments";
import { createInvestmentWithSchedule, deleteInvestment, setPaused } from "./investment-commands";
import { recordInvestmentContribution, reverseInvestmentContribution } from "./linked-payments";
import { investedValueMinor, investmentReturns } from "@/domain/services/investment";

const today = "2026-06-15";

describe("FP-8 investments", () => {
  it("create SIP + schedule + contributed/uncontributed atomic + Investment category + no duplicate + no-transaction + valuation + delete", async () => {
    await withTestDatabase(async (db) => {
      const ctx = createRepoContext(db, { deviceId: "t", now: () => 1_772_000_000_000 });
      const accounts = accountsRepository(ctx);
      const bank = await accounts.create({ name: "Bank", type: "bank", balanceMinor: 100_000 });
      await categoriesRepository(ctx).create({
        name: "Investment",
        icon: "TrendingUp",
        isPreset: true,
        colorIndex: 5,
      });
      const created = await createInvestmentWithSchedule(
        ctx,
        {
          instrumentType: "mutualFund",
          name: "MF",
          amountMinor: 1_000,
          date: "2026-01-01",
          note: "n",
          accountId: bank.id,
          isRecurring: true,
          cadence: "monthly",
          autopayEnabled: false,
          isActive: true,
          isPaused: false,
          priorAmountMinor: 5_000,
        },
        today,
      );
      expect(created.ok).toBe(true);
      if (!created.ok) return;
      const id = created.value.investment.id;
      expect(created.value.occurrences).toBeGreaterThan(0);
      const invRepo = investmentsRepository(ctx);
      const occRepo = investmentOccurrencesRepository(ctx);
      const occ = await occRepo.listByParent(id);
      expect(new Set(occ.map((o) => o.dueDate)).size).toBe(occ.length);
      const inv = await invRepo.get(id);
      expect(inv?.isRecurring).toBe(true);
      expect(inv?.priorAmountMinor).toBe(5_000);
      const first = occ[0]!;
      const before = (await accounts.get(bank.id))!.balanceMinor;
      const paid = await recordInvestmentContribution(ctx, {
        occurrenceId: first.id,
        investment: inv!,
        actualAmountMinor: 1_000,
        today,
        occurredAt: 1_772_000_000_000,
        contributedOn: today,
      });
      expect(paid.ok).toBe(true);
      if (!paid.ok) return;
      expect((await accounts.get(bank.id))!.balanceMinor).toBe(before - 1_000);
      expect((await occRepo.get(first.id))?.isContributed).toBe(true);
      expect((await occRepo.get(first.id))?.linkedTransactionId).toBeTruthy();
      // Investment category assigned
      const tx = await db.transactions.get(paid.value.transactionId!);
      const invCat = await db.categories.filter((c) => c.name === "Investment").first();
      expect(tx?.categoryId).toBe(invCat?.id);
      expect(tx?.type).toBe("expense");
      expect(tx?.isLendingRepayment).toBe(false);
      // no duplicate
      const dup = await recordInvestmentContribution(ctx, {
        occurrenceId: first.id,
        investment: inv!,
        actualAmountMinor: 1_000,
        today,
        occurredAt: 1_772_000_000_000,
      });
      expect(dup.ok && dup.value.status).toBe("already-paid");
      expect((await accounts.get(bank.id))!.balanceMinor).toBe(before - 1_000);
      // reverse once
      const un = await reverseInvestmentContribution(ctx, first.id);
      expect(un.ok && un.value.status).toBe("reversed");
      expect((await accounts.get(bank.id))!.balanceMinor).toBe(before);
      const un2 = await reverseInvestmentContribution(ctx, first.id);
      expect(un2.ok && un2.value.status).toBe("not-paid");
      // no-transaction explicit
      const second = occ[1]!;
      const noTx = await recordInvestmentContribution(ctx, {
        occurrenceId: second.id,
        investment: inv!,
        actualAmountMinor: 1_000,
        today,
        occurredAt: 1_772_000_000_000,
        createTransaction: false,
      });
      expect(noTx.ok && noTx.value.status).toBe("no-transaction");
      const revNoTx = await reverseInvestmentContribution(ctx, second.id);
      expect(revNoTx.ok && revNoTx.value.status).toBe("reversed-unlinked-legacy");
      // invested uses app records + contributions; current not invested; no fake returns; manual valuation
      const current = await occRepo.listByParent(id);
      expect(investedValueMinor(inv!, current)).toBe(5_000);
      expect(investmentReturns(inv!, current, today)).toBeNull();
      await invRepo.update(id, { currentValueMinor: 9_000, lastValuationDate: today });
      const valued = await invRepo.get(id);
      expect(
        investmentReturns(valued!, await occRepo.listByParent(id), today)?.absoluteReturnMinor,
      ).toBeGreaterThan(0);
      // pause removes future uncontributed; history kept; no double
      await recordInvestmentContribution(ctx, {
        occurrenceId: second.id,
        investment: valued!,
        actualAmountMinor: 1_000,
        today,
        occurredAt: 1_772_000_000_000,
        createTransaction: false,
      });
      await setPaused(ctx, id, true, today);
      const afterPause = await occRepo.listByParent(id);
      expect(afterPause.some((o) => o.isContributed)).toBe(true);
      expect(afterPause.filter((o) => !o.isContributed && o.dueDate > today).length).toBe(0);
      // delete cascades; linked transactions independent
      const txCount = await db.transactions.count();
      await deleteInvestment(ctx, id);
      expect(await occRepo.listByParent(id)).toHaveLength(0);
      expect(await db.transactions.count()).toBe(txCount);
    });
  });
});
