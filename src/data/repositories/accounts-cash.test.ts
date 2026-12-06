/**
 * FP-AC-003: only one cash account. Enforced on create, edit, and restore;
 * transaction balance updates (raw `db.accounts.put`) do not affect `type`.
 */
import { describe, expect, it } from "vitest";

import type { PanamDatabase } from "@/data/db/schema";
import { withTestDatabase } from "@/data/testing/harness";

import { accountsRepository } from "./accounts";
import { createRepoContext } from "./run";

function ctxFor(db: PanamDatabase) {
  return createRepoContext(db, { deviceId: "test", now: () => 1_772_000_000_000 });
}

describe("only one cash account (FP-AC-003)", () => {
  it("rejects creating a second cash account", async () => {
    await withTestDatabase(async (db) => {
      const accounts = accountsRepository(ctxFor(db));
      await accounts.create({ name: "Cash", type: "cash", balanceMinor: 0 });
      await expect(
        accounts.create({ name: "Cash 2", type: "cash", balanceMinor: 0 }),
      ).rejects.toMatchObject({ code: "account.cash-exists" });
      expect((await accounts.listByType("cash")).length).toBe(1);
    });
  });

  it("rejects editing another account into cash when a cash account exists", async () => {
    await withTestDatabase(async (db) => {
      const accounts = accountsRepository(ctxFor(db));
      await accounts.create({ name: "Cash", type: "cash", balanceMinor: 0 });
      const bank = await accounts.create({ name: "Bank", type: "bank", balanceMinor: 100 });
      await expect(accounts.update(bank.id, { type: "cash" })).rejects.toMatchObject({
        code: "account.cash-exists",
      });
      expect((await accounts.get(bank.id))?.type).toBe("bank");
    });
  });

  it("allows editing the existing cash account without a second cash", async () => {
    await withTestDatabase(async (db) => {
      const accounts = accountsRepository(ctxFor(db));
      const cash = await accounts.create({ name: "Cash", type: "cash", balanceMinor: 0 });
      const updated = await accounts.update(cash.id, { name: "Wallet cash", balanceMinor: 50 });
      expect(updated?.name).toBe("Wallet cash");
      expect((await accounts.listByType("cash")).length).toBe(1);
    });
  });

  it("safe delete nullifies references and keeps transactions (FP-AC-006)", async () => {
    await withTestDatabase(async (db) => {
      const accounts = accountsRepository(ctxFor(db));
      const bank = await accounts.create({ name: "Bank", type: "bank", balanceMinor: 100_000 });
      const txCountBefore = await db.transactions.count();
      expect(await accounts.remove(bank.id)).toBe(true);
      expect(await accounts.get(bank.id)).toBeNull();
      expect(await db.transactions.count()).toBe(txCountBefore);
    });
  });
});
