/**
 * M1.3 — investment identity (ISIN/symbol) edit + clearing contracts.
 *
 * Identity-only updates and explicit clearings must never move money, never
 * create or remove financial transactions/events, never disturb recurring
 * schedules or contributed history, and must actually persist/clear through
 * the repository merge contract (`EntityPatch` explicit-undefined semantics).
 *
 * fake-indexeddb persistence; financial values checked against documented
 * invariants (`03` §4, `05` §2).
 */
import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";

import type { Investment, InvestmentOccurrence } from "@/domain/models/entities";
import { createTestDatabase, type TestDatabase } from "@/data/testing/harness";

import { updateInvestmentPreservingPaid } from "./investment-commands";
import { createRepoContext } from "./run";
import { runUnitOfWork } from "./unit-of-work";

const NOW = 1_772_000_000_000;
const TODAY = "2026-12-01";
const VALID_ISIN = "INE009A01029";
const OTHER_ISIN = "INE467B01029"; // checksum-valid, distinct security

async function setup(): Promise<{
  source: TestDatabase;
  ctx: ReturnType<typeof createRepoContext>;
  investment: Investment;
  transactionId: string;
  eventCountBefore: number;
}> {
  const source = await createTestDatabase();
  const ctx = createRepoContext(source.db, { now: () => NOW, deviceId: "t" });

  const investment: Investment = {
    id: "inv-ident",
    createdAt: NOW,
    updatedAt: NOW,
    deviceId: "t",
    instrumentType: "stock",
    name: "Reliance Industries",
    amountMinor: 250_000,
    date: "2026-01-15",
    note: "",
    isRecurring: true,
    cadence: "monthly",
    isActive: true,
    isPaused: false,
    autopayEnabled: false,
    priorAmountMinor: 0,
    currentValueMinor: 300_000,
    lastValuationDate: "2026-11-30",
  };
  await source.db.investments.put(investment);

  // One contributed occurrence with a linked transaction (paid history) and
  // one future uncontributed occurrence (schedule).
  const contributed: InvestmentOccurrence = {
    id: "io-paid",
    createdAt: NOW,
    updatedAt: NOW,
    deviceId: "t",
    parentId: investment.id,
    dueDate: "2026-11-15",
    expectedAmountMinor: 250_000,
    actualAmountMinor: 250_000,
    isContributed: true,
    contributedDate: "2026-11-15",
    isBounced: false,
    isPaused: false,
    linkedTransactionId: "tx-paid",
  };
  const future: InvestmentOccurrence = {
    id: "io-future",
    createdAt: NOW,
    updatedAt: NOW,
    deviceId: "t",
    parentId: investment.id,
    dueDate: "2026-12-15",
    expectedAmountMinor: 250_000,
    isContributed: false,
    isBounced: false,
    isPaused: false,
  };
  await source.db.investmentOccurrences.put(contributed);
  await source.db.investmentOccurrences.put(future);
  await source.db.transactions.put({
    id: "tx-paid",
    createdAt: NOW,
    updatedAt: NOW,
    deviceId: "t",
    amountMinor: 250_000,
    occurredAt: NOW,
    localDate: "2026-11-15",
    note: "Investment contribution",
    type: "investment",
    accountId: "acct-1",
    isSplit: false,
    isLendingRepayment: false,
    isCardPaymentSettlement: false,
  } as never);

  // Establish the canonical event projection for the seeded paid history so
  // the identity-only edit below can be asserted to change nothing financial.
  await runUnitOfWork(ctx, async (uow) => {
    await uow.rebuildEvents();
  });
  const eventCountBefore = await source.db.events.count();
  return { source, ctx, investment, transactionId: "tx-paid", eventCountBefore };
}

describe("investment identity edits — financial invariants + clearing (M1.3)", () => {
  it("identity-only update changes nothing financial and persists identifiers", async () => {
    const { source, ctx, investment, transactionId, eventCountBefore } = await setup();
    try {
      const r = await updateInvestmentPreservingPaid(
        ctx,
        investment.id,
        { isin: VALID_ISIN, symbol: "RELIANCE" },
        TODAY,
      );
      expect(r.ok).toBe(true);

      const after = (await source.db.investments.get(investment.id))!;
      // Identity persisted.
      expect(after.isin).toBe(VALID_ISIN);
      expect(after.symbol).toBe("RELIANCE");
      // Financial invariants: id, amounts, valuation untouched.
      expect(after.id).toBe(investment.id);
      expect(after.amountMinor).toBe(250_000);
      expect(after.currentValueMinor).toBe(300_000);
      expect(after.lastValuationDate).toBe("2026-11-30");
      expect(after.isRecurring).toBe(true);
      expect(after.cadence).toBe("monthly");

      // Paid history + linked transaction preserved.
      const paid = (await source.db.investmentOccurrences.get("io-paid"))!;
      expect(paid.isContributed).toBe(true);
      expect(paid.linkedTransactionId).toBe(transactionId);
      expect(paid.actualAmountMinor).toBe(250_000);
      expect(await source.db.transactions.get(transactionId)).toBeDefined();

      // Schedule preserved (paid + one future uncontributed regenerated or kept).
      const occurrences = await source.db.investmentOccurrences.where("parentId").equals(investment.id).toArray();
      expect(occurrences.some((o) => o.id === "io-paid" && o.isContributed)).toBe(true);

      // No financial event created or removed by the identity-only edit.
      expect(await source.db.events.count()).toBe(eventCountBefore);
      expect(await source.db.transactions.count()).toBe(1);
    } finally {
      await source.destroy();
    }
  });

  it("explicitly clears identifiers (both, then ISIN only, then symbol only) without financial effects", async () => {
    const { source, ctx, investment, eventCountBefore } = await setup();
    try {
      // Seed identifiers first.
      expect(
        (
          await updateInvestmentPreservingPaid(
            ctx,
            investment.id,
            { isin: VALID_ISIN, symbol: "RELIANCE" },
            TODAY,
          )
        ).ok,
      ).toBe(true);

      // Clear BOTH via explicit-undefined patch keys.
      expect(
        (
          await updateInvestmentPreservingPaid(
            ctx,
            investment.id,
            { isin: undefined, symbol: undefined },
            TODAY,
          )
        ).ok,
      ).toBe(true);
      let after = (await source.db.investments.get(investment.id))!;
      // Cleared identifiers are undefined-valued locally; JSON serialization
      // drops the keys entirely (asserted at the workspace boundary in
      // cloud-workspace.test.ts) and PostgreSQL stores NULL (sync-pg.test.ts).
      expect(after.isin).toBeUndefined();
      expect(after.symbol).toBeUndefined();
      expect(after.amountMinor).toBe(250_000);
      expect(after.currentValueMinor).toBe(300_000);
      expect(await source.db.transactions.count()).toBe(1);
      expect(await source.db.events.count()).toBe(eventCountBefore);

      // Set again, then clear ISIN ONLY — symbol must survive.
      await updateInvestmentPreservingPaid(
        ctx,
        investment.id,
        { isin: VALID_ISIN, symbol: "RELIANCE" },
        TODAY,
      );
      await updateInvestmentPreservingPaid(ctx, investment.id, { isin: undefined }, TODAY);
      after = (await source.db.investments.get(investment.id))!;
      expect(after.isin).toBeUndefined();
      expect(after.symbol).toBe("RELIANCE");

      // Clear SYMBOL ONLY — isin must remain absent (stays cleared).
      await updateInvestmentPreservingPaid(ctx, investment.id, { symbol: undefined }, TODAY);
      after = (await source.db.investments.get(investment.id))!;
      expect(after.isin).toBeUndefined();
      expect(after.symbol).toBeUndefined();
      expect(await source.db.transactions.count()).toBe(1);
      expect(await source.db.events.count()).toBe(eventCountBefore);
    } finally {
      await source.destroy();
    }
  });

  it("identity replacement persists a different valid ISIN; unchanged fields survive reload", async () => {
    const { source, ctx, investment } = await setup();
    try {
      await updateInvestmentPreservingPaid(
        ctx,
        investment.id,
        { isin: VALID_ISIN, symbol: "RELIANCE" },
        TODAY,
      );
      // Explicit replacement.
      await updateInvestmentPreservingPaid(
        ctx,
        investment.id,
        { isin: OTHER_ISIN, symbol: "TCS" },
        TODAY,
      );
      const after = (await source.db.investments.get(investment.id))!;
      expect(after.isin).toBe(OTHER_ISIN);
      expect(after.symbol).toBe("TCS");
      // Omitted keys left the stored valuation untouched.
      expect(after.currentValueMinor).toBe(300_000);
      expect(after.lastValuationDate).toBe("2026-11-30");
    } finally {
      await source.destroy();
    }
  });
});
