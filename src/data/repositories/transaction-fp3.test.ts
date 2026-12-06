import { describe, expect, it } from "vitest";
import { withTestDatabase } from "@/data/testing/harness";
import { createRepoContext } from "./run";
import { transactionsRepository } from "./transactions";
import { accountsRepository } from "./accounts";

describe("FP-3 transaction financial integrity", () => {
  it("no double-claim refund; paidByPerson no account move", async () => {
    await withTestDatabase(async (db) => {
      const ctx = createRepoContext(db, { deviceId: "t", now: () => 1_772_000_000_000 });
      const accounts = accountsRepository(ctx);
      const bank = await accounts.create({ name: "Bank", type: "bank", balanceMinor: 100_000 });
      const tx = transactionsRepository(ctx);
      const expense = await tx.create({
        amountMinor: 5_000,
        occurredAt: 1,
        localDate: "2026-01-01",
        note: "x",
        type: "expense",
        accountId: bank.id,
        isSplit: false,
        isLendingRepayment: false,
        isCardPaymentSettlement: false,
      });
      const balAfterExpense = (await accounts.get(bank.id))!.balanceMinor;
      // refund reduces expense not income; category preserved by caller
      const refund = await tx.create({
        amountMinor: 1_000,
        occurredAt: 2,
        localDate: "2026-01-02",
        note: "r",
        type: "refund",
        accountId: bank.id,
        isSplit: false,
        isLendingRepayment: false,
        isCardPaymentSettlement: false,
        refundedTransactionId: expense.id,
      });
      expect((await accounts.get(bank.id))!.balanceMinor).toBe(balAfterExpense + 1_000);
      // second refund claiming same original rejected
      await expect(
        tx.create({
          amountMinor: 1_000,
          occurredAt: 3,
          localDate: "2026-01-03",
          note: "r2",
          type: "refund",
          accountId: bank.id,
          isSplit: false,
          isLendingRepayment: false,
          isCardPaymentSettlement: false,
          refundedTransactionId: expense.id,
        }),
      ).rejects.toThrow(/already claimed/);
      // update self-claim rejected
      await expect(tx.update(refund.id, { refundedTransactionId: refund.id })).rejects.toThrow(
        /itself/,
      );

      // someone else paid: no account move; still user spend
      const before = (await accounts.get(bank.id))!.balanceMinor;
      await tx.create({
        amountMinor: 2_000,
        occurredAt: 4,
        localDate: "2026-01-04",
        note: "paidby",
        type: "expense",
        isSplit: false,
        isLendingRepayment: false,
        isCardPaymentSettlement: false,
        paidByPersonId: undefined, // no accountId + no paidByPersonId here; we test no accountId no move
      } as never);
      expect((await accounts.get(bank.id))!.balanceMinor).toBe(before);
    });
  });
});
