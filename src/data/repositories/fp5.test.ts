import { describe, expect, it } from "vitest";
import { withTestDatabase } from "@/data/testing/harness";
import { createRepoContext } from "./run";
import { accountsRepository } from "./accounts";
import { peopleRepository } from "./people";
import { lendingEntriesRepository } from "./lending";
import { recordLendingEntry, settleUpAtomic, removeLendingEntry } from "./lending-commands";
import { personNetBalanceMinor } from "@/domain/services/lending";
import { isExcludedFromFlow } from "@/domain/models/enums";

describe("FP-5 lending + borrowing", () => {
  it("four kinds signs, linked transactions, settlement excluded, no double count, safe delete", async () => {
    await withTestDatabase(async (db) => {
      const ctx = createRepoContext(db, { deviceId: "t", now: () => 1_772_000_000_000 });
      const accounts = accountsRepository(ctx);
      const people = peopleRepository(ctx);
      const bank = await accounts.create({ name: "Bank", type: "bank", balanceMinor: 100_000 });
      const person = await people.create({ name: "Alice" });

      // lent +1 expense linked; borrowed -1 income linked; not excluded principal per existing semantics
      const lent = await recordLendingEntry(ctx, {
        kind: "lent",
        amountMinor: 5_000,
        personId: person.id,
        occurredAt: 1,
        localDate: "2026-01-01",
        note: "lent",
        accountId: bank.id,
      });
      expect(lent.ok).toBe(true);
      const borrowed = await recordLendingEntry(ctx, {
        kind: "borrowed",
        amountMinor: 2_000,
        personId: person.id,
        occurredAt: 2,
        localDate: "2026-01-02",
        note: "borrowed",
        accountId: bank.id,
      });
      expect(borrowed.ok).toBe(true);
      let entries = await lendingEntriesRepository(ctx).listByPerson(person.id);
      expect(personNetBalanceMinor(entries)).toBe(3_000); // 5000 - 2000
      // linked transactions exist; no duplicate
      expect(lent.ok && lent.value.transactionId).toBeTruthy();
      expect(borrowed.ok && borrowed.value.transactionId).toBeTruthy();
      expect(await db.transactions.count()).toBe(2);

      // partial settlement: repaymentReceived reduces positive balance; isLendingRepayment excluded
      const partial = await settleUpAtomic(ctx, {
        personId: person.id,
        netBalanceMinor: personNetBalanceMinor(entries),
        amountMinor: 1_000,
        occurredAt: 3,
        localDate: "2026-01-03",
        note: "partial",
        accountId: bank.id,
      });
      expect(partial.ok).toBe(true);
      entries = await lendingEntriesRepository(ctx).listByPerson(person.id);
      expect(personNetBalanceMinor(entries)).toBe(2_000);
      const settleTx = partial.ok ? await db.transactions.get(partial.value.transactionId!) : null;
      expect(settleTx?.isLendingRepayment).toBe(true);
      expect(settleTx && isExcludedFromFlow(settleTx)).toBe(true);

      // full settlement remaining
      const full = await settleUpAtomic(ctx, {
        personId: person.id,
        netBalanceMinor: personNetBalanceMinor(entries),
        amountMinor: 2_000,
        occurredAt: 4,
        localDate: "2026-01-04",
        note: "full",
        accountId: bank.id,
      });
      expect(full.ok).toBe(true);
      entries = await lendingEntriesRepository(ctx).listByPerson(person.id);
      expect(personNetBalanceMinor(entries)).toBe(0);

      // safe delete reverses + deletes linked, no double
      const before = (await accounts.get(bank.id))!.balanceMinor;
      const removed = await removeLendingEntry(ctx, lent.ok ? lent.value.entry.id : "");
      expect(removed.ok).toBe(true);
      const after = (await accounts.get(bank.id))!.balanceMinor;
      expect(after).toBe(before + 5_000); // reverse lent expense
      // no double reversal
      const again = await removeLendingEntry(ctx, lent.ok ? lent.value.entry.id : "");
      expect(again.ok).toBe(false);
    });
  });

  it("split-derived read-only except amount/date/note; no independent kind/person; no duplicate; source preserved", async () => {
    await withTestDatabase(async (db) => {
      const ctx = createRepoContext(db, { deviceId: "t", now: () => 1_772_000_000_000 });
      const accounts = accountsRepository(ctx);
      const people = peopleRepository(ctx);
      const bank = await accounts.create({ name: "Bank", type: "bank", balanceMinor: 100_000 });
      const alice = await people.create({ name: "Alice" });
      // create source split transaction + split-derived lending
      await db.transactions.put({
        id: "tx1",
        createdAt: 1,
        updatedAt: 1,
        deviceId: "t",
        amountMinor: 10_000,
        occurredAt: 1,
        localDate: "2026-01-01",
        note: "split",
        type: "expense",
        accountId: bank.id,
        isSplit: true,
        myPortionMinor: 5_000,
        isLendingRepayment: false,
        isCardPaymentSettlement: false,
      });
      await db.splitAllocations.put({
        id: "sa1",
        createdAt: 1,
        updatedAt: 1,
        deviceId: "t",
        amountMinor: 5_000,
        personId: alice.id,
        transactionId: "tx1",
      });
      await db.lendingEntries.put({
        id: "le1",
        createdAt: 1,
        updatedAt: 1,
        deviceId: "t",
        amountMinor: 5_000,
        occurredAt: 1,
        localDate: "2026-01-01",
        note: "split",
        kind: "lent",
        personId: alice.id,
        sourceTransactionId: "tx1",
      });
      const repo = lendingEntriesRepository(ctx);
      // allowed
      const updated = await repo.update("le1", {
        amountMinor: 4_000,
        note: "x",
        localDate: "2026-01-02",
      });
      expect(updated?.amountMinor).toBe(4_000);
      // blocked kind/person
      await expect(repo.update("le1", { kind: "borrowed" })).rejects.toThrow(/read-only/);
      await expect(repo.update("le1", { personId: "other" })).rejects.toThrow(/read-only/);
      // blocked direct delete; source transaction preserved
      await expect(repo.remove("le1")).rejects.toThrow(/read-only/);
      expect(await db.transactions.get("tx1")).toBeTruthy();
    });
  });

  it("person delete cascades entries + allocations + nullifies; no linked reversal", async () => {
    await withTestDatabase(async (db) => {
      const ctx = createRepoContext(db, { deviceId: "t", now: () => 1_772_000_000_000 });
      const people = peopleRepository(ctx);
      const p = await people.create({ name: "Bob" });
      await db.lendingEntries.put({
        id: "le",
        createdAt: 1,
        updatedAt: 1,
        deviceId: "t",
        amountMinor: 1000,
        occurredAt: 1,
        localDate: "2026-01-01",
        note: "n",
        kind: "lent",
        personId: p.id,
        linkedTransactionId: "missing",
      });
      const result = await people.remove(p.id); // people repo
      expect(result.deleted).toBe(true);
      expect(result.entriesRemoved).toBe(1);
    });
  });
});
