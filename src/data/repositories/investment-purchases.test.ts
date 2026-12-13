import { describe, expect, it } from "vitest";
import { flowTotals, netWorthBreakdown } from "@/domain/services/aggregation";
import { investedValueMinor } from "@/domain/services/investment";
import {
  acquisitionCostMinor,
  summarizeInvestmentAcquisition,
} from "@/domain/services/investment-lots";
import { valuationConflictState } from "@/domain/services/investment-valuation";
import { account, investment } from "@/domain/testing/factories";
import { startOfLocalDayInstant } from "@/domain/dates";
import { newId } from "@/lib/ids";
import { exportV2Backup } from "../backup/v2";
import { importV2Backup } from "../backup/restore";
import { withTestDatabase } from "../testing/harness";
import { recordInvestmentPurchase, type PurchaseInput } from "./investment-purchases";
import {
  createInvestmentWithSchedule,
  resolveInvestmentValuationConflict,
} from "./investment-commands";
import { recordInvestmentContribution } from "./linked-payments";
import { createRepoContext } from "./run";
import { investmentsRepository, investmentOccurrencesRepository } from "./investments";
import { transactionsRepository } from "./transactions";

const today = "2026-07-01";
const baselineBalance = 450_000;
const total = 100_250;

function purchase(investmentId: string, payment: PurchaseInput["payment"]): PurchaseInput {
  return {
    id: newId(),
    investmentId,
    payment,
    acquiredOn: today,
    quantity: "10.123",
    unitPriceDecimal: "98.76",
    grossAmountMinor: 100_000,
    confirmedGrossAmountMinor: 100_000,
    sourceEvidence: "Synthetic confirmation 10.123 @ 98.76, gross 1,000.00",
    directCharges: {
      complete: true,
      items: [
        { description: "Brokerage", amountMinor: 200 },
        { description: "Exchange charge", amountMinor: 50 },
      ],
    },
  };
}

describe("investment purchase accounting", () => {
  it("records historical evidence without a debit and preserves unknown legacy costs", async () => {
    await withTestDatabase(async (db) => {
      const bank = account({ balanceMinor: baselineBalance });
      const holding = investment({ accountId: bank.id, amountMinor: 1500 });
      const legacy = investment({ amountMinor: 1500 });
      await db.accounts.add(bank);
      await db.investments.bulkAdd([holding, legacy]);
      const ctx = createRepoContext(db);
      const input = { ...purchase(holding.id, { kind: "historical" }) };
      delete input.directCharges;
      const result = await recordInvestmentPurchase(ctx, input);
      expect(result).toMatchObject({
        ok: true,
        value: { id: input.id, purchase: { kind: "historical" } },
      });
      expect(await recordInvestmentPurchase(ctx, input)).toEqual(result);
      const saved = (await db.investments.get(holding.id))!;
      expect(saved.acquisition?.lots).toHaveLength(1);
      expect(summarizeInvestmentAcquisition(saved.acquisition)).toEqual({
        ok: true,
        value: {
          quantity: { status: "partial", known: "10.123" },
          costBasisMinor: { status: "unknown" },
        },
      });
      expect(await db.investments.get(legacy.id)).toEqual(legacy);
      expect(investedValueMinor(saved, [])).toBe(1500);
      expect(await db.accounts.get(bank.id)).toEqual(bank);
      expect(await db.transactions.count()).toBe(0);
      expect(await db.events.count()).toBe(0);
    });
  });

  it("posts one funded debit and investment event, replays safely, and restores complete V2 evidence", async () => {
    await withTestDatabase(async (db) => {
      const funding = account({ balanceMinor: baselineBalance });
      const holding = investment({ amountMinor: 1400, isin: "INE123A01016" });
      await db.accounts.add(funding);
      await db.investments.add(holding);
      const ctx = createRepoContext(db);
      const input = purchase(holding.id, { kind: "funded", accountId: funding.id });
      const result = await recordInvestmentPurchase(ctx, input);
      expect(result).toMatchObject({
        ok: true,
        value: {
          id: input.id,
          purchase: { kind: "funded", transactionId: input.id },
        },
      });
      expect(await recordInvestmentPurchase(ctx, input)).toEqual(result);
      expect(await recordInvestmentPurchase(ctx, { ...input, quantity: "11" })).toMatchObject({
        ok: false,
      });
      const [debit] = await db.transactions.toArray();
      expect(debit).toMatchObject({
        id: input.id,
        accountId: funding.id,
        amountMinor: total,
        type: "expense",
        investmentPurchase: { investmentId: holding.id, lotId: input.id },
      });
      expect(await db.transactions.count()).toBe(1);
      const [event] = await db.events.toArray();
      expect(event).toMatchObject({
        type: "investment",
        sourceType: "transaction",
        sourceId: input.id,
        accountId: funding.id,
        amountMinor: total,
      });
      expect(await db.events.count()).toBe(1);
      expect(flowTotals([debit!]).netExpenseMinor).toBe(0);
      const funded = (await db.accounts.get(funding.id))!;
      expect(funded.balanceMinor).toBe(baselineBalance - total);
      expect(netWorthBreakdown([funded]).netWorthMinor).toBe(baselineBalance - total);
      const saved = (await db.investments.get(holding.id))!;
      expect(saved.amountMinor).toBe(1400);
      expect(investedValueMinor(saved, [])).toBe(1400 + total);
      expect(acquisitionCostMinor(saved.acquisition!.lots[0]!)).toEqual({ ok: true, value: total });
      await expect(transactionsRepository(ctx).remove(input.id)).rejects.toMatchObject({
        code: "investment.purchase-payment",
      });
      db.close();
      await db.open();
      expect(await db.investments.get(holding.id)).toEqual(saved);
      const backup = JSON.parse(await exportV2Backup(db));
      await withTestDatabase(async (target) => {
        expect((await importV2Backup(target, backup)).ok).toBe(true);
        expect(await target.investments.get(holding.id)).toEqual(saved);
        expect(await target.transactions.get(input.id)).toEqual(debit);
        expect(await target.events.toArray()).toEqual([
          expect.objectContaining({
            sourceId: input.id,
            type: "investment",
            amountMinor: total,
          }),
        ]);
        const tampered = { ...backup, transactions: [{ ...debit, amountMinor: total - 1 }] };
        expect(await importV2Backup(target, tampered)).toMatchObject({ ok: false });
        expect(await target.transactions.get(input.id)).toEqual(debit);
      });
    });
  });

  it("links a paid contribution exactly once and preserves schedules, other payments and valuation resolution", async () => {
    await withTestDatabase(async (db) => {
      const funding = account({ balanceMinor: baselineBalance });
      await db.accounts.add(funding);
      const ctx = createRepoContext(db);
      const created = await createInvestmentWithSchedule(
        ctx,
        {
          name: "Recurring fund",
          instrumentType: "mutualFund",
          amountMinor: total,
          priorAmountMinor: 1234,
          accountId: funding.id,
          date: today,
          isRecurring: true,
          cadence: "monthly",
        },
        today,
      );
      if (!created.ok) throw Error(created.error.message);
      const holding = created.value.investment;
      const valuations = [
        { id: "v1", valuationDate: today, marketValueMinor: 200_000, confirmed: true },
        { id: "v2", valuationDate: today, marketValueMinor: 230_000, confirmed: true },
      ];
      await investmentsRepository(ctx).update(holding.id, {
        valuations,
        currentValueMinor: 200_000,
        lastValuationDate: today,
      });
      expect(
        (
          await resolveInvestmentValuationConflict(ctx, {
            investmentId: holding.id,
            valuationDate: today,
            resolvedValuationId: "v2",
            resolvedMarketValueMinor: 230_000,
          })
        ).ok,
      ).toBe(true);
      const [occurrence] = await investmentOccurrencesRepository(ctx).listByParent(holding.id);
      const contributed = await recordInvestmentContribution(ctx, {
        investment: holding,
        occurrenceId: occurrence!.id,
        actualAmountMinor: total,
        today,
        occurredAt: startOfLocalDayInstant(today),
      });
      if (!contributed.ok) throw Error(contributed.error.message);
      const transactionId = contributed.value.transactionId!;
      const occurrences = await db.investmentOccurrences.toArray();
      const ledger = await db.transactions.toArray();
      const events = await db.events.toArray();
      const input = purchase(holding.id, { kind: "linked", transactionId });
      const result = await recordInvestmentPurchase(ctx, input);
      expect(result).toMatchObject({
        ok: true,
        value: { purchase: { kind: "linked", transactionId } },
      });
      expect(await recordInvestmentPurchase(ctx, input)).toEqual(result);
      expect(await recordInvestmentPurchase(ctx, { ...input, id: newId() })).toMatchObject({
        ok: false,
      });
      const other = investment({ accountId: funding.id });
      await db.investments.add(other);
      expect(
        await recordInvestmentPurchase(ctx, { ...input, id: newId(), investmentId: other.id }),
      ).toMatchObject({ ok: false });
      expect(await db.investmentOccurrences.toArray()).toEqual(occurrences);
      expect(await db.transactions.toArray()).toEqual(ledger);
      expect(await db.events.toArray()).toEqual(events);
      expect((await db.accounts.get(funding.id))?.balanceMinor).toBe(baselineBalance - total);
      const saved = (await db.investments.get(holding.id))!;
      expect(investedValueMinor(saved, occurrences)).toBe(total + 1234);
      expect(saved.valuations).toEqual(valuations);
      expect(valuationConflictState(saved, today)).toMatchObject({
        kind: "resolved",
        resolvedValuationId: "v2",
      });
    });
  });

  it("rejects unresolved and invalid purchases and rolls back a debit when the lot write fails", async () => {
    await withTestDatabase(async (db) => {
      const funding = account({ balanceMinor: baselineBalance });
      const holding = investment();
      await db.accounts.add(funding);
      await db.investments.add(holding);
      const ctx = createRepoContext(db);
      const input = purchase(holding.id, { kind: "funded", accountId: funding.id });
      const unresolved = { ...input };
      delete unresolved.confirmedGrossAmountMinor;
      for (const invalid of [
        unresolved,
        { ...input, quantity: "0" },
        { ...input, quantity: "-1" },
        { ...input, unitPriceDecimal: "-1" },
        { ...input, unitPriceDecimal: "1e3" },
        {
          ...input,
          grossAmountMinor: Number.MAX_SAFE_INTEGER,
          confirmedGrossAmountMinor: Number.MAX_SAFE_INTEGER,
        },
        { ...input, payment: { kind: "funded", accountId: "missing" } as const },
      ]) {
        expect(await recordInvestmentPurchase(ctx, invalid)).toMatchObject({ ok: false });
      }
      await db.accounts.put({ ...funding, balanceMinor: -Number.MAX_SAFE_INTEGER });
      expect(await recordInvestmentPurchase(ctx, input)).toMatchObject({
        ok: false,
        error: { code: "investment.purchase-overflow" },
      });
      await db.accounts.put(funding);
      await db.investments.put({ ...holding, amountMinor: Number.MAX_SAFE_INTEGER });
      expect(await recordInvestmentPurchase(ctx, input)).toMatchObject({
        ok: false,
        error: { code: "investment.purchase-overflow" },
      });
      await db.investments.put(holding);
      db.investments.hook("updating", () => {
        throw new Error("Synthetic lot write failure");
      });
      expect(await recordInvestmentPurchase(ctx, input)).toMatchObject({ ok: false });
      expect(await db.transactions.count()).toBe(0);
      expect(await db.events.count()).toBe(0);
      expect(await db.accounts.get(funding.id)).toEqual(funding);
      expect(await db.investments.get(holding.id)).toEqual(holding);
    });
  });
});
