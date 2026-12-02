/**
 * `UnitOfWork` atomicity — `09` §6.4, `10` Phase 2 acceptance: "atomicity".
 *
 * The observable proof that nested repository writes join the enclosing
 * transaction: a command that ran inside a unit must not survive a later
 * throw. If it had opened its own transaction, it would have committed.
 */

import { describe, expect, it } from "vitest";

import { withTestDatabase } from "@/data/testing/harness";

import { createRepoContext } from "./run";
import { runUnitOfWork, unitOfWorkFor } from "./unit-of-work";

const NOW = 1_772_000_000_000;

describe("runUnitOfWork", () => {
  it("commits every repository command as one unit", async () => {
    await withTestDatabase(async (db) => {
      const ctx = createRepoContext(db, { now: () => NOW, deviceId: "test-device" });

      const result = await runUnitOfWork(ctx, async (uow) => {
        const account = await uow.accounts.create({
          name: "Bank",
          type: "bank",
          balanceMinor: 0,
        });
        const category = await uow.categories.create({
          name: "Food",
          icon: "utensils",
          isPreset: false,
          colorIndex: 0,
        });
        const tx = await uow.transactions.create({
          amountMinor: 1_000,
          occurredAt: NOW,
          localDate: "2026-12-01",
          note: "",
          type: "expense",
          accountId: account.id,
          categoryId: category.id,
          isSplit: false,
          isLendingRepayment: false,
          isCardPaymentSettlement: false,
        });
        const { inserted } = await uow.rebuildEvents();
        return { accountId: account.id, txId: tx.id, inserted };
      });

      expect(result.inserted).toBe(1);
      expect(await db.accounts.get(result.accountId)).toBeDefined();
      expect(await db.transactions.get(result.txId)).toBeDefined();
      expect(await db.events.count()).toBe(1);
      expect((await db.accounts.get(result.accountId))?.balanceMinor).toBe(-1_000);
    });
  });

  it("rolls back every command when the callback throws", async () => {
    await withTestDatabase(async (db) => {
      const ctx = createRepoContext(db, { now: () => NOW, deviceId: "test-device" });

      await expect(
        runUnitOfWork(ctx, async (uow) => {
          await uow.accounts.create({ name: "Ghost", type: "bank", balanceMinor: 0 });
          await uow.settings.update({ amountsHidden: true });
          throw new Error("boom");
        }),
      ).rejects.toThrow("boom");

      // Nothing survived: the account, the settings patch and any events.
      expect(await db.accounts.count()).toBe(0);
      const settings = await db.settings.get("app");
      expect(settings?.amountsHidden).toBe(false);
      expect(await db.events.count()).toBe(0);
    });
  });

  it("nested repository writes join the enclosing transaction", async () => {
    await withTestDatabase(async (db) => {
      const ctx = createRepoContext(db, { now: () => NOW, deviceId: "test-device" });

      // Each repository call would commit on its own; surviving together is
      // only possible if every `write()` joined the unit's transaction.
      await expect(
        runUnitOfWork(ctx, async (uow) => {
          await uow.people.create({ name: "Ravi" });
          await uow.categories.create({ name: "A", icon: "a", isPreset: false, colorIndex: 0 });
          await uow.categories.create({ name: "B", icon: "b", isPreset: false, colorIndex: 1 });
          throw new Error("after three commits");
        }),
      ).rejects.toThrow();

      expect(await db.people.count()).toBe(0);
      expect(await db.categories.count()).toBe(0);
    });
  });

  it("unitOfWorkFor builds the facade for a database", async () => {
    await withTestDatabase(async (db) => {
      const uow = unitOfWorkFor(db, { now: () => NOW, deviceId: "unit-device" });
      const account = await uow.accounts.create({
        name: "Cash",
        type: "cash",
        balanceMinor: 500,
      });
      expect(account.deviceId).toBe("unit-device");
      expect(uow.ctx.db).toBe(db);
      expect(await uow.settings.get()).toMatchObject({ id: "app", timezone: "Asia/Kolkata" });
    });
  });
});
