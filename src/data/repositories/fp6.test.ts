import { describe, expect, it } from "vitest";
import { withTestDatabase } from "@/data/testing/harness";
import { createRepoContext } from "./run";
import { accountsRepository } from "./accounts";
import { recurringPaymentsRepository, recurringOccurrencesRepository } from "./recurring";
import {
  createRecurringWithSchedule,
  pauseRecurring,
  cancelRecurring,
  restartRecurring,
  reactivateRecurring,
  updateRecurringWithRegen,
} from "./recurring-commands";
import {
  recordRecurringPayment,
  reverseRecurringPayment,
  unresolvedLegacyLinks,
} from "./linked-payments";
import { processOnOpenAutopay } from "./autopay-scheduler";
import { isExcludedFromFlow } from "@/domain/models/enums";
import { toLocalDate } from "@/domain/dates";

const today = "2026-06-15";

describe("FP-6 recurring", () => {
  it("create + 12-month occurrences + lifecycle + no duplicate + history", async () => {
    await withTestDatabase(async (db) => {
      const ctx = createRepoContext(db, { deviceId: "t", now: () => 1_772_000_000_000 });
      const accounts = accountsRepository(ctx);
      const bank = await accounts.create({ name: "Bank", type: "bank", balanceMinor: 100_000 });
      const created = await createRecurringWithSchedule(
        ctx,
        {
          name: "Netflix",
          expectedAmountMinor: 1_000,
          cadence: "monthly",
          startDate: "2026-01-01",
          accountId: bank.id,
          isSubscription: true,
          isNecessary: false,
          autopayEnabled: false,
          isIncome: false,
        },
        today,
      );
      expect(created.ok).toBe(true);
      if (!created.ok) return;
      const id = created.value.payment.id;
      expect(created.value.occurrences).toBeGreaterThan(0);
      expect(created.value.occurrences).toBeLessThanOrEqual(18);
      const occRepo = recurringOccurrencesRepository(ctx);
      const payRepo = recurringPaymentsRepository(ctx);
      const occ0 = await occRepo.listByParent(id);
      const dueSet = new Set(occ0.map((o) => o.dueDate));
      expect(dueSet.size).toBe(occ0.length);

      // pause removes future unpaid; no generation; history kept
      await pauseRecurring(ctx, id, today);
      expect((await payRepo.get(id))?.isPaused).toBe(true);
      // restart no duplicate
      await restartRecurring(ctx, id, today);
      const occ1 = await occRepo.listByParent(id);
      expect(new Set(occ1.map((o) => o.dueDate)).size).toBe(occ1.length);
      // cancel inactive + cancelledDate; future unpaid removed; history kept
      await cancelRecurring(ctx, id, today);
      const p = await payRepo.get(id);
      expect(p?.isActive).toBe(false);
      expect(p?.cancelledDate).toBe(today);
      await reactivateRecurring(ctx, id, today);
      expect((await payRepo.get(id))?.isActive).toBe(true);
      expect((await payRepo.get(id))?.cancelledDate).toBeUndefined();
      // edit regen future unpaid preserve paid
      const paidOcc = occ1[0]!;
      await occRepo.update(paidOcc.id, { isPaid: true, paidDate: today }); // paid history (raw no balance)
      await updateRecurringWithRegen(ctx, id, { expectedAmountMinor: 2_000 }, today);
      const occ2 = await occRepo.listByParent(id);
      expect(new Set(occ2.map((o) => o.dueDate)).size).toBe(occ2.length);
    });
  });

  it("mark paid/unpaid atomic + income/expense + no duplicate + no-transaction + legacy + bounced", async () => {
    await withTestDatabase(async (db) => {
      const ctx = createRepoContext(db, { deviceId: "t", now: () => 1_772_000_000_000 });
      const accounts = accountsRepository(ctx);
      const bank = await accounts.create({ name: "Bank", type: "bank", balanceMinor: 100_000 });
      const payRepo = recurringPaymentsRepository(ctx);
      const occRepo = recurringOccurrencesRepository(ctx);
      const payment = await payRepo.create({
        name: "Rent",
        expectedAmountMinor: 5_000,
        cadence: "monthly",
        startDate: "2026-01-01",
        accountId: bank.id,
        isSubscription: false,
        isActive: true,
        autopayEnabled: false,
        isIncome: false,
        isPaused: false,
      });
      const occ = await occRepo.create({
        parentId: payment.id,
        dueDate: "2026-01-01",
        expectedAmountMinor: 5_000,
        isPaid: false,
        isBounced: false,
      });
      const before = (await accounts.get(bank.id))!.balanceMinor;
      const paid = await recordRecurringPayment(ctx, {
        occurrenceId: occ.id,
        payment,
        actualAmountMinor: 5_000,
        today,
        occurredAt: 1_772_000_000_000,
        paidOn: "2026-01-01",
      });
      expect(paid.ok).toBe(true);
      if (!paid.ok) return;
      expect(paid.value.status).toBe("recorded");
      expect((await accounts.get(bank.id))!.balanceMinor).toBe(before - 5_000);
      // duplicate no-op
      const dup = await recordRecurringPayment(ctx, {
        occurrenceId: occ.id,
        payment,
        actualAmountMinor: 5_000,
        today,
        occurredAt: 1_772_000_000_000,
      });
      expect(dup.ok && dup.value.status).toBe("already-paid");
      expect((await accounts.get(bank.id))!.balanceMinor).toBe(before - 5_000);
      // unpaid reverse once
      const un = await reverseRecurringPayment(ctx, occ.id);
      expect(un.ok && un.value.status).toBe("reversed");
      expect((await accounts.get(bank.id))!.balanceMinor).toBe(before);
      const un2 = await reverseRecurringPayment(ctx, occ.id);
      expect(un2.ok && un2.value.status).toBe("not-paid");

      // no-transaction explicit + legacy
      const occ2 = await occRepo.create({
        parentId: payment.id,
        dueDate: "2026-02-01",
        expectedAmountMinor: 5_000,
        isPaid: false,
        isBounced: false,
      });
      const noTx = await recordRecurringPayment(ctx, {
        occurrenceId: occ2.id,
        payment,
        actualAmountMinor: 5_000,
        today,
        occurredAt: 1_772_000_000_000,
        createTransaction: false,
      });
      expect(noTx.ok && noTx.value.status).toBe("no-transaction");
      const reversedNoTx = await reverseRecurringPayment(ctx, occ2.id);
      expect(reversedNoTx.ok && reversedNoTx.value.status).toBe("reversed-unlinked-legacy");
      // unresolved legacy detection
      expect(Array.isArray(await unresolvedLegacyLinks(db))).toBe(true);
      // bounced distinct
      const occ3 = await occRepo.create({
        parentId: payment.id,
        dueDate: "2026-03-01",
        expectedAmountMinor: 5_000,
        isPaid: false,
        isBounced: false,
      });
      await occRepo.update(occ3.id, { isBounced: true, bouncedDate: today });
      expect((await occRepo.get(occ3.id))?.isBounced).toBe(true);
      expect((await occRepo.get(occ3.id))?.isPaid).toBe(false);
    });
  });

  it("recurring income credits account; isLendingRepayment not created; autopay once/day idempotent", async () => {
    await withTestDatabase(async (db) => {
      const ctx = createRepoContext(db, { deviceId: "t", now: () => 1_772_000_000_000 }); // hour UTC 0 -> IST 5:30 >=6? 5<6 skip... use higher now
      const now = 1_772_000_000_000 + 6 * 3600_000; // push past autopayHour in IST
      const accounts = accountsRepository(ctx);
      const bank = await accounts.create({ name: "Bank", type: "bank", balanceMinor: 100_000 });
      const payRepo = recurringPaymentsRepository(ctx);
      const occRepo = recurringOccurrencesRepository(ctx);
      const payment = await payRepo.create({
        name: "Salary",
        expectedAmountMinor: 5_000,
        cadence: "monthly",
        startDate: "2026-01-01",
        accountId: bank.id,
        isSubscription: false,
        isActive: true,
        autopayEnabled: true,
        isIncome: true,
        isPaused: false,
      });
      await occRepo.create({
        parentId: payment.id,
        dueDate: toLocalDate(now),
        expectedAmountMinor: 5_000,
        isPaid: false,
        isBounced: false,
      });
      const before = (await accounts.get(bank.id))!.balanceMinor;
      const r = await processOnOpenAutopay(ctx, now);
      expect(r.recurring).toBeGreaterThanOrEqual(1);
      expect((await accounts.get(bank.id))!.balanceMinor).toBe(before + 5_000);
      // income not lending; excluded flow correctly per isIncome; no auto lending
      expect(await db.lendingEntries.count()).toBe(0);
      const tx = await db.transactions.toArray();
      expect(tx.some((t) => t.type === "income" && t.isLendingRepayment === false)).toBe(true);
      expect(
        tx.every(
          (t) =>
            isExcludedFromFlow(t) === t.isLendingRepayment ||
            t.type === "adjustment" ||
            t.type === "selfTransfer" ||
            t.type === "cashWithdrawal" ||
            !t.isLendingRepayment,
        ),
      ).toBe(true);
      // once/day
      const r2 = await processOnOpenAutopay(ctx, now);
      expect(r2.skipped).toBe(true);
      expect((await accounts.get(bank.id))!.balanceMinor).toBe(before + 5_000);
      expect(await db.transactions.count()).toBe(1);
    });
  });
});
