/**
 * Repository CRUD — `09` §6.4, `10` Phase 2 acceptance: "CRUD",
 * "monetary precision".
 *
 * Runs against fake-indexeddb through the real open path (harness).
 */

import { describe, expect, it } from "vitest";

import type { PanamDatabase } from "@/data/db/schema";
import { withTestDatabase } from "@/data/testing/harness";

import { accountsRepository } from "./accounts";
import { categoriesRepository } from "./categories";
import { createRepoContext, type RepoContext } from "./run";
import { transactionsRepository } from "./transactions";

const NOW = 1_772_000_000_000;
const DEVICE = "test-device";

function ctxFor(db: PanamDatabase, now = NOW): RepoContext {
  return createRepoContext(db, { now: () => now, deviceId: DEVICE });
}

describe("accounts repository", () => {
  it("creates with identity, reads, patches and deletes", async () => {
    await withTestDatabase(async (db) => {
      const accounts = accountsRepository(ctxFor(db));

      const created = await accounts.create({ name: "HDFC", type: "bank", balanceMinor: 100_000 });
      expect(created.id).toEqual(expect.any(String));
      expect(created.id.length).toBeGreaterThan(0);
      expect(created.createdAt).toBe(NOW);
      expect(created.updatedAt).toBe(NOW);
      expect(created.deviceId).toBe(DEVICE);
      expect(created.balanceMinor).toBe(100_000);

      expect(await accounts.get(created.id)).toEqual(created);
      expect(await accounts.list()).toHaveLength(1);
      expect(await accounts.listByType("bank")).toHaveLength(1);
      expect(await accounts.listByType("creditCard")).toHaveLength(0);

      const patched = await accounts.update(created.id, { name: "HDFC 2" });
      expect(patched?.name).toBe("HDFC 2");
      expect(patched?.createdAt).toBe(NOW);

      expect(await accounts.update("missing", { name: "nope" })).toBeNull();
      expect(await accounts.remove("missing")).toBe(false);
      expect(await accounts.remove(created.id)).toBe(true);
      expect(await accounts.get(created.id)).toBeNull();
    });
  });

  it("touches only updatedAt when the clock advances", async () => {
    await withTestDatabase(async (db) => {
      const created = await accountsRepository(ctxFor(db)).create({
        name: "Cash",
        type: "cash",
        balanceMinor: 0,
      });
      const later = await accountsRepository(ctxFor(db, NOW + 5_000)).update(created.id, {
        balanceMinor: 1_000,
      });
      expect(later?.createdAt).toBe(NOW);
      expect(later?.updatedAt).toBe(NOW + 5_000);
      expect(later?.balanceMinor).toBe(1_000);
    });
  });

  it("put is a full-fidelity replace used by import", async () => {
    await withTestDatabase(async (db) => {
      const accounts = accountsRepository(ctxFor(db));
      const created = await accounts.create({ name: "Wallet", type: "wallet", balanceMinor: 5 });
      await accounts.put({ ...created, balanceMinor: 999, deviceId: "import" });
      const reread = await accounts.get(created.id);
      expect(reread?.balanceMinor).toBe(999);
      expect(reread?.deviceId).toBe("import");
    });
  });
});

describe("transactions repository", () => {
  it("applies, reverses and re-applies balance effects in exact paise", async () => {
    await withTestDatabase(async (db) => {
      const ctx = ctxFor(db);
      const accounts = accountsRepository(ctx);
      const transactions = transactionsRepository(ctx);

      const bank = await accounts.create({ name: "Bank", type: "bank", balanceMinor: 100_000 });

      const expense = await transactions.create({
        amountMinor: 25_000,
        occurredAt: NOW,
        localDate: "2026-12-01",
        note: "groceries",
        type: "expense",
        accountId: bank.id,
        isSplit: false,
        isLendingRepayment: false,
        isCardPaymentSettlement: false,
      });
      expect((await accounts.get(bank.id))?.balanceMinor).toBe(75_000);

      const income = await transactions.create({
        amountMinor: 10_000,
        occurredAt: NOW,
        localDate: "2026-12-01",
        note: "refund job",
        type: "income",
        accountId: bank.id,
        isSplit: false,
        isLendingRepayment: false,
        isCardPaymentSettlement: false,
      });
      expect((await accounts.get(bank.id))?.balanceMinor).toBe(85_000);

      // Reverses the old effect (25 000) and applies the new one (30 000).
      await transactions.update(expense.id, { amountMinor: 30_000 });
      expect((await accounts.get(bank.id))?.balanceMinor).toBe(80_000);

      // Reverses the income leg before deleting.
      await transactions.remove(income.id);
      expect((await accounts.get(bank.id))?.balanceMinor).toBe(70_000);

      const balance = (await accounts.get(bank.id))?.balanceMinor ?? -1;
      expect(Number.isSafeInteger(balance)).toBe(true);
      expect(await transactions.get(expense.id)).toMatchObject({ amountMinor: 30_000 });
      expect(await transactions.get(income.id)).toBeNull();
    });
  });

  it("moves both legs for a transfer", async () => {
    await withTestDatabase(async (db) => {
      const ctx = ctxFor(db);
      const accounts = accountsRepository(ctx);
      const transactions = transactionsRepository(ctx);

      const from = await accounts.create({ name: "From", type: "bank", balanceMinor: 50_000 });
      const to = await accounts.create({ name: "To", type: "bank", balanceMinor: 0 });

      await transactions.create({
        amountMinor: 20_000,
        occurredAt: NOW,
        localDate: "2026-12-01",
        note: "move",
        type: "selfTransfer",
        accountId: from.id,
        toAccountId: to.id,
        isSplit: false,
        isLendingRepayment: false,
        isCardPaymentSettlement: false,
      });

      expect((await accounts.get(from.id))?.balanceMinor).toBe(30_000);
      expect((await accounts.get(to.id))?.balanceMinor).toBe(20_000);
    });
  });

  it("grows a credit card balance when money is owed", async () => {
    await withTestDatabase(async (db) => {
      const ctx = ctxFor(db);
      const accounts = accountsRepository(ctx);
      const transactions = transactionsRepository(ctx);

      const card = await accounts.create({
        name: "Card",
        type: "creditCard",
        balanceMinor: 0,
        creditLimitMinor: 200_000,
      });
      await transactions.create({
        amountMinor: 5_000,
        occurredAt: NOW,
        localDate: "2026-12-01",
        note: "purchase",
        type: "expense",
        accountId: card.id,
        isSplit: false,
        isLendingRepayment: false,
        isCardPaymentSettlement: false,
      });
      expect((await accounts.get(card.id))?.balanceMinor).toBe(5_000);
    });
  });

  it("put (import path) never touches balances", async () => {
    await withTestDatabase(async (db) => {
      const ctx = ctxFor(db);
      const accounts = accountsRepository(ctx);
      const transactions = transactionsRepository(ctx);

      const bank = await accounts.create({ name: "Bank", type: "bank", balanceMinor: 42_000 });
      await transactions.put({
        id: "tx-imported",
        amountMinor: 10_000,
        occurredAt: NOW,
        localDate: "2026-12-01",
        note: "",
        type: "expense",
        accountId: bank.id,
        isSplit: false,
        isLendingRepayment: false,
        isCardPaymentSettlement: false,
        createdAt: NOW,
        updatedAt: NOW,
        deviceId: "import",
      });
      expect((await accounts.get(bank.id))?.balanceMinor).toBe(42_000);
      expect(await transactions.get("tx-imported")).not.toBeNull();
    });
  });

  it("lists by date range and account through indexes", async () => {
    await withTestDatabase(async (db) => {
      const ctx = ctxFor(db);
      const accounts = accountsRepository(ctx);
      const transactions = transactionsRepository(ctx);
      const bank = await accounts.create({ name: "Bank", type: "bank", balanceMinor: 0 });

      const draft = (localDate: string) => ({
        amountMinor: 100,
        occurredAt: NOW,
        localDate,
        note: "",
        type: "expense" as const,
        accountId: bank.id,
        isSplit: false,
        isLendingRepayment: false,
        isCardPaymentSettlement: false,
      });
      await transactions.create(draft("2026-11-30"));
      await transactions.create(draft("2026-12-01"));
      await transactions.create(draft("2026-12-02"));

      const ranged = await transactions.listByDateRange("2026-12-01", "2026-12-03");
      expect(ranged.map((t) => t.localDate)).toEqual(["2026-12-01", "2026-12-02"]);
      expect(await transactions.listByAccount(bank.id)).toHaveLength(3);
      expect(await transactions.update("missing", { note: "x" })).toBeNull();
    });
  });
});

describe("categories repository", () => {
  it("reports prior usage then nullifies references on delete", async () => {
    await withTestDatabase(async (db) => {
      const ctx = ctxFor(db);
      const categories = categoriesRepository(ctx);
      const transactions = transactionsRepository(ctx);
      const accounts = accountsRepository(ctx);

      const category = await categories.create({
        name: "Food",
        icon: "utensils",
        isPreset: false,
        colorIndex: 3,
      });
      const bank = await accounts.create({ name: "Bank", type: "bank", balanceMinor: 0 });
      await transactions.create({
        amountMinor: 100,
        occurredAt: NOW,
        localDate: "2026-12-01",
        note: "",
        type: "expense",
        accountId: bank.id,
        categoryId: category.id,
        isSplit: false,
        isLendingRepayment: false,
        isCardPaymentSettlement: false,
      });

      const result = await categories.remove(category.id);
      expect(result.deleted).toBe(true);
      expect(result.inUse.transactions).toBe(1);

      const kept = await transactions.list();
      expect(kept).toHaveLength(1);
      expect(kept[0]?.categoryId).toBeUndefined();
      // The derived event is nullified too, so drift stays clean.
      expect((await db.events.toArray())[0]?.categoryId).toBeUndefined();

      expect(await categories.remove(category.id).then((r) => r.deleted)).toBe(false);
    });
  });

  it("listPresets filters booleans in JS (unindexable keys)", async () => {
    await withTestDatabase(async (db) => {
      const categories = categoriesRepository(ctxFor(db));
      await categories.create({ name: "A", icon: "a", isPreset: true, colorIndex: 0 });
      await categories.create({ name: "B", icon: "b", isPreset: false, colorIndex: 1 });

      const presets = await categories.listPresets();
      expect(presets.map((c) => c.name)).toEqual(["A"]);
    });
  });
});
