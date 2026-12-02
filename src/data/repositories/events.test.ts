/**
 * Derived `events` projection — D-01, `09` §8.1, `10` Phase 2 acceptance:
 * "rebuildEvents() idempotent".
 */

import { describe, expect, it } from "vitest";

import type { PanamDatabase } from "@/data/db/schema";
import { withTestDatabase } from "@/data/testing/harness";
import { diffRows, eventKey, V1_ROUND_TRIP_IGNORES } from "@/data/backup/diff";
import type { MoneyEvent } from "@/domain/models/entities";

import { accountsRepository } from "./accounts";
import { recurringPaymentsRepository, recurringOccurrencesRepository } from "./recurring";
import { createRepoContext, type RepoContext } from "./run";
import { transactionsRepository } from "./transactions";
import { runIntegrityCheck } from "./integrity";
import { rebuildEvents } from "./events";

const NOW = 1_772_000_000_000;

function ctxFor(db: PanamDatabase): RepoContext {
  return createRepoContext(db, { now: () => NOW, deviceId: "test-device" });
}

async function seedSources(ctx: RepoContext): Promise<void> {
  const accounts = accountsRepository(ctx);
  const transactions = transactionsRepository(ctx);
  const payments = recurringPaymentsRepository(ctx);
  const occurrences = recurringOccurrencesRepository(ctx);

  const bank = await accounts.create({ name: "Bank", type: "bank", balanceMinor: 0 });
  await transactions.create({
    amountMinor: 2_500,
    occurredAt: NOW,
    localDate: "2026-12-01",
    note: "salary",
    type: "income",
    accountId: bank.id,
    isSplit: false,
    isLendingRepayment: false,
    isCardPaymentSettlement: false,
  });
  const payment = await payments.create({
    name: "Rent",
    expectedAmountMinor: 20_000,
    cadence: "monthly",
    startDate: "2026-01-01",
    accountId: bank.id,
    isSubscription: false,
    isActive: true,
    autopayEnabled: false,
    isIncome: false,
    isPaused: false,
  });
  // Paid → projects; unpaid → never does.
  await occurrences.create({
    parentId: payment.id,
    dueDate: "2026-12-01",
    expectedAmountMinor: 20_000,
    actualAmountMinor: 20_000,
    isPaid: true,
    paidDate: "2026-12-01",
    isBounced: false,
  });
  await occurrences.create({
    parentId: payment.id,
    dueDate: "2027-01-01",
    expectedAmountMinor: 20_000,
    isPaid: false,
    isBounced: false,
  });
}

describe("incremental projection", () => {
  it("creates, updates and removes events with their source", async () => {
    await withTestDatabase(async (db) => {
      const ctx = ctxFor(db);
      const accounts = accountsRepository(ctx);
      const transactions = transactionsRepository(ctx);
      const bank = await accounts.create({ name: "Bank", type: "bank", balanceMinor: 0 });

      const tx = await transactions.create({
        amountMinor: 1_000,
        occurredAt: NOW,
        localDate: "2026-12-01",
        note: "lunch",
        type: "expense",
        accountId: bank.id,
        isSplit: false,
        isLendingRepayment: false,
        isCardPaymentSettlement: false,
      });

      let events = await db.events.toArray();
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        sourceType: "transaction",
        sourceId: tx.id,
        amountMinor: 1_000,
        accountId: bank.id,
        deviceId: "test-device",
      });

      await transactions.update(tx.id, { amountMinor: 1_500 });
      events = await db.events.toArray();
      expect(events).toHaveLength(1);
      expect(events[0]?.amountMinor).toBe(1_500);

      await transactions.remove(tx.id);
      expect(await db.events.count()).toBe(0);
    });
  });

  it("projects only paid occurrences (unpaid rows never emit)", async () => {
    await withTestDatabase(async (db) => {
      const ctx = ctxFor(db);
      await seedSources(ctx);

      const events = await db.events.toArray();
      const sources = events.map((e) => `${e.sourceType}:${e.sourceId}`);
      expect(sources.filter((s) => s.startsWith("recurring:"))).toHaveLength(1);
      expect(sources.filter((s) => s.startsWith("transaction:"))).toHaveLength(1);
      expect(events).toHaveLength(2);
    });
  });
});

describe("rebuildEvents", () => {
  it("regenerates identical content: running it twice is a no-op", async () => {
    await withTestDatabase(async (db) => {
      const ctx = ctxFor(db);
      await seedSources(ctx);

      const first = await rebuildEvents(ctx);
      expect(first.inserted).toBe(2);
      const firstRows = await db.events.toArray();

      const second = await rebuildEvents(ctx);
      expect(second.inserted).toBe(2);
      const secondRows = await db.events.toArray();

      // Same sources, same content — only identity/timestamps regenerate.
      const differences = diffRows<MoneyEvent>("events", firstRows, secondRows, {
        ignore: V1_ROUND_TRIP_IGNORES.events ?? new Set<string>(),
        keyOf: eventKey,
      });
      expect(differences).toEqual([]);

      // Third run stays stable, and the drift check agrees.
      await rebuildEvents(ctx);
      expect(await db.events.count()).toBe(2);
      const integrity = await runIntegrityCheck(ctx);
      expect(integrity.eventsDrift).toEqual({ missing: [], extra: [] });
      expect(integrity.ok).toBe(true);
    });
  });

  it("repairs a damaged projection", async () => {
    await withTestDatabase(async (db) => {
      const ctx = ctxFor(db);
      await seedSources(ctx);
      await rebuildEvents(ctx);

      // Damage: one event deleted, one duplicated for the same source.
      const [victim] = await db.events.toArray();
      if (!victim) throw new Error("seed produced no events");
      await db.events.delete(victim.id);
      await db.events.put({ ...victim, id: "stray-duplicate" });

      const repaired = await rebuildEvents(ctx);
      expect(repaired.inserted).toBe(2);
      expect(await db.events.count()).toBe(2);
      expect((await runIntegrityCheck(ctx)).eventsDrift).toEqual({ missing: [], extra: [] });
    });
  });
});
