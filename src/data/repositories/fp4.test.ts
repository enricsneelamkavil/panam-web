import { describe, expect, it } from "vitest";
import { withTestDatabase } from "@/data/testing/harness";
import { createRepoContext } from "./run";
import { accountsRepository } from "./accounts";
import { categoriesRepository } from "./categories";
import { recordCardPayment, reverseCardPayment } from "./card-payment-commands";
import { createEmiWithSchedule } from "./emi-commands";
import { creditCardEmisRepository, emiInstallmentsRepository } from "./loans";
import { recordEmiInstallmentPayment, reverseEmiInstallmentPayment } from "./linked-payments";
import { toLocalDate } from "@/domain/dates";

describe("FP-4 credit cards + EMI", () => {
  it("recordCardPayment atomic bill payment + extra + reversal; no double count; Credit Card Bill", async () => {
    await withTestDatabase(async (db) => {
      const ctx = createRepoContext(db, { deviceId: "t", now: () => 1_772_000_000_000 });
      const accounts = accountsRepository(ctx);
      // seed Credit Card Bill
      await categoriesRepository(ctx).create({
        name: "Credit Card Bill",
        icon: "CreditCard",
        isPreset: true,
        colorIndex: 20,
      });
      const card = await accounts.create({
        name: "Visa",
        type: "creditCard",
        balanceMinor: 10_000,
        network: "visa",
      });
      const bank = await accounts.create({ name: "Bank", type: "bank", balanceMinor: 100_000 });

      const result = await recordCardPayment(ctx, {
        type: "billPayment",
        amountMinor: 5_000,
        feeAmountMinor: 100,
        extraUnloggedAmountMinor: 500,
        date: "2026-01-15",
        note: "pay",
        cardId: card.id,
        sourceAccountId: bank.id,
        occurredAt: 1_772_000_000_000,
      });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.value.sourceTransactionId).toBeTruthy();
      expect(result.value.feeTransactionId).toBeTruthy();
      // card reduces debt by full amount; source settlement amount-extra + fee; settlement excluded
      expect((await accounts.get(card.id))!.balanceMinor).toBe(5_000);
      // source balance = 100000 - (5000-500) - 500; billPayment fee is recorded, extra is separate leg
      expect((await accounts.get(bank.id))!.balanceMinor).toBe(95_000);
      // no cardTransactionId assigned
      expect(result.value.payment.cardTransactionId).toBeUndefined();
      expect(result.value.payment.sourceTransactionId).toBe(result.value.sourceTransactionId);

      const reversed = await reverseCardPayment(ctx, result.value.payment.id);
      expect(reversed.ok).toBe(true);
      expect((await accounts.get(card.id))!.balanceMinor).toBe(10_000);
      expect((await accounts.get(bank.id))!.balanceMinor).toBe(100_000);
      // no double reversal
      const again = await reverseCardPayment(ctx, result.value.payment.id);
      expect(again.ok).toBe(false);
    });
  });

  it("createEmiWithSchedule + atomic mark paid/unpaid + delete cascade; principal informational", async () => {
    await withTestDatabase(async (db) => {
      const ctx = createRepoContext(db, { deviceId: "t", now: () => 1_772_000_000_000 });
      const accounts = accountsRepository(ctx);
      const card = await accounts.create({ name: "Visa", type: "creditCard", balanceMinor: 0 });
      const created = await createEmiWithSchedule(ctx, {
        name: "TV",
        accountId: card.id,
        principalAmountMinor: 120_000,
        monthlyAmountMinor: 10_000,
        tenureMonths: 12,
        startDate: "2026-01-01",
      });
      expect(created.ok).toBe(true);
      if (!created.ok) return;
      const emiId = created.value.emi.id;
      expect(created.value.installments).toBe(12);
      // principal informational; no auto card balance
      expect((await accounts.get(card.id))!.balanceMinor).toBe(0);
      const inst = await emiInstallmentsRepository(ctx).listByParent(emiId);
      expect(inst.length).toBe(12);

      const today = toLocalDate(1_772_000_000_000);
      const paid = await recordEmiInstallmentPayment(ctx, {
        emi: created.value.emi,
        installmentId: inst[0]!.id,
        actualAmountMinor: 10_000,
        today,
        occurredAt: 1_772_000_000_000,
      });
      expect(paid.ok).toBe(true);
      // expense on card increases debt once; one linked tx
      expect((await accounts.get(card.id))!.balanceMinor).toBe(10_000);
      const afterPaid = await emiInstallmentsRepository(ctx).get(inst[0]!.id);
      expect(afterPaid?.isPaid).toBe(true);
      expect(afterPaid?.linkedTransactionId).toBeTruthy();

      const unpaid = await reverseEmiInstallmentPayment(ctx, inst[0]!.id);
      expect(unpaid.ok).toBe(true);
      expect((await accounts.get(card.id))!.balanceMinor).toBe(0);
      expect((await emiInstallmentsRepository(ctx).get(inst[0]!.id))?.isPaid).toBe(false);
      expect(
        (await emiInstallmentsRepository(ctx).get(inst[0]!.id))?.linkedTransactionId,
      ).toBeUndefined();

      // delete cascades installments; linked transactions independent
      await recordEmiInstallmentPayment(ctx, {
        emi: created.value.emi,
        installmentId: inst[1]!.id,
        actualAmountMinor: 10_000,
        today,
        occurredAt: 1_772_000_000_000,
      });
      const repo = creditCardEmisRepository(ctx);
      const removed = await repo.remove(emiId);
      expect(removed.deleted).toBe(true);
      expect(await emiInstallmentsRepository(ctx).listByParent(emiId)).toHaveLength(0);
      expect(await db.transactions.count()).toBe(1); // linked transaction independent, not silently reversed
    });
  });
});
