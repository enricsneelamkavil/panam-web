import { describe, expect, it } from "vitest";
import { startOfLocalDayInstant } from "@/domain/dates";
import type { Investment } from "@/domain/models/entities";
import { flowTotals, netWorthBreakdown } from "@/domain/services/aggregation";
import {
  investmentPosition,
  previewInvestmentDisposal,
} from "@/domain/services/investment-disposals";
import { buildMonthlyReplay } from "@/domain/services/replay";
import { investedValueMinor } from "@/domain/services/investment";
import { account, investment, transaction } from "@/domain/testing/factories";
import { newId } from "@/lib/ids";
import { exportV1Backup } from "../backup/v1-export";
import { exportV2Backup, parseV2Backup } from "../backup/v2";
import { importV2Backup } from "../backup/restore";
import { createTestDatabase, withTestDatabase } from "../testing/harness";
import { accountsRepository } from "./accounts";
import {
  normalizeDisposalEvidence,
  recordInvestmentDisposal,
  type DisposalInput,
} from "./investment-disposals";
import { recordInvestmentPurchase } from "./investment-purchases";
import { investmentsRepository } from "./investments";
import { createRepoContext } from "./run";
import { transactionsRepository } from "./transactions";

const disposedOn = "2026-06-15";
const now = () => startOfLocalDayInstant("2026-06-20");
const initialBalance = 10_000;
const netProceeds = 299;

function setup() {
  const bank = account({ balanceMinor: initialBalance });
  const holding = investment({
    accountId: bank.id,
    amountMinor: 9000,
    acquisition: {
      quantityComplete: true,
      costComplete: true,
      lots: [
        {
          id: "initial",
          acquiredOn: "2026-01-15",
          quantity: "2",
          grossAmountMinor: 310,
          directCharges: {
            complete: true,
            items: [{ description: "Acquisition charge", amountMinor: 5 }],
          },
        },
      ],
    },
  });
  return { bank, holding };
}

function sale(
  holding: Investment,
  proceeds: DisposalInput["proceeds"] = { kind: "historical" },
): DisposalInput {
  return {
    id: newId(),
    investmentId: holding.id,
    disposedOn,
    quantity: "01.00",
    unitPriceDecimal: "3",
    directCharges: [{ description: "Brokerage", amountMinor: 1 }],
    proceeds,
  };
}

describe("the disposal unit of work", () => {
  it("records historical evidence, replays by stable ID, and refuses unsafe V1 export", async () => {
    await withTestDatabase(async (db) => {
      const { bank, holding } = setup();
      const secondHolding = investment({ acquisition: holding.acquisition! });
      await db.accounts.add(bank);
      await db.investments.bulkAdd([holding, secondHolding]);
      const ctx = createRepoContext(db, { now });
      const input = sale(holding);
      const result = await recordInvestmentDisposal(ctx, input);
      expect(result).toMatchObject({
        ok: true,
        value: {
          id: input.id,
          quantity: "1",
          allocatedCostMinor: 158,
          realizedGainMinor: 141,
          proceeds: { kind: "historical" },
        },
      });
      expect(await recordInvestmentDisposal(ctx, { ...input, quantity: "1" })).toEqual(result);
      expect(await recordInvestmentDisposal(ctx, { ...input, quantity: "1.1" })).toMatchObject({
        ok: false,
        error: { code: "investment.disposal-replay" },
      });
      expect(
        await recordInvestmentDisposal(ctx, { ...input, investmentId: secondHolding.id }),
      ).toMatchObject({ ok: false, error: { code: "investment.disposal-replay" } });
      const persisted = (await db.investments.get(holding.id))!;
      expect(persisted.acquisition).toEqual(holding.acquisition);
      expect(persisted.disposals).toHaveLength(1);
      expect(investedValueMinor(persisted, [])).toBe(9000);
      expect(await db.accounts.get(bank.id)).toEqual(bank);
      expect(await db.transactions.count()).toBe(0);
      expect(await db.events.count()).toBe(0);
      await expect(exportV1Backup(db)).rejects.toThrow("confirmed investment disposals");
    });
  });

  it("credits one account and event, preserves evidence across reopen and V2 restore, and protects links", async () => {
    const source = await createTestDatabase();
    const target = await createTestDatabase();
    try {
      const { db } = source;
      const { bank, holding } = setup();
      await db.accounts.add(bank);
      await db.investments.add(holding);
      const ctx = createRepoContext(db, { now });
      const input = sale(holding, { kind: "funded", accountId: bank.id });
      const result = await recordInvestmentDisposal(ctx, input);
      expect(result.ok).toBe(true);
      source.close();
      await db.open();
      expect(await recordInvestmentDisposal(ctx, input)).toEqual(result);
      const transactions = await db.transactions.toArray();
      expect(transactions).toEqual([
        expect.objectContaining({
          id: input.id,
          accountId: bank.id,
          type: "income",
          amountMinor: netProceeds,
          investmentDisposal: { investmentId: holding.id, disposalId: input.id },
        }),
      ]);
      expect(flowTotals(transactions)).toMatchObject({ incomeMinor: 0, netExpenseMinor: 0 });
      expect(netWorthBreakdown(await db.accounts.toArray()).netWorthMinor).toBe(
        initialBalance + netProceeds,
      );
      expect(await db.events.toArray()).toEqual([
        expect.objectContaining({
          sourceId: input.id,
          type: "investmentProceeds",
          amountMinor: netProceeds,
          accountId: bank.id,
        }),
      ]);
      expect(
        buildMonthlyReplay({
          events: await db.events.toArray(),
          transactions,
          accounts: await db.accounts.toArray(),
          cardPayments: [],
          recurringPayments: [],
          today: "2026-07-01",
          month: "2026-06-01",
        }),
      ).toMatchObject({
        incomeMinor: 0,
        investedMinor: 0,
        savingsMinor: 0,
        netWorthChangeMinor: netProceeds,
      });
      const payload = JSON.parse(await exportV2Backup(db));
      expect((await importV2Backup(target.db, payload)).ok).toBe(true);
      expect(await target.db.investments.get(holding.id)).toEqual(
        await db.investments.get(holding.id),
      );
      expect(await target.db.transactions.toArray()).toEqual(transactions);
      expect(await target.db.accounts.get(bank.id)).toEqual(await db.accounts.get(bank.id));
      expect(await target.db.events.toArray()).toEqual([
        expect.objectContaining({
          sourceId: input.id,
          type: "investmentProceeds",
          amountMinor: netProceeds,
        }),
      ]);

      const repo = transactionsRepository(ctx);
      await expect(repo.update(input.id, { type: "expense" })).rejects.toMatchObject({
        code: "investment.disposal-credit",
      });
      await expect(repo.remove(input.id)).rejects.toMatchObject({
        code: "investment.disposal-credit",
      });
      await expect(repo.put({ ...transactions[0]!, amountMinor: 1 })).rejects.toMatchObject({
        code: "investment.disposal-credit",
      });
      await expect(accountsRepository(ctx).remove(bank.id)).rejects.toMatchObject({
        code: "investment.disposal-account",
      });
      await expect(
        accountsRepository(ctx).update(bank.id, { type: "creditCard" }),
      ).rejects.toMatchObject({ code: "investment.disposal-account" });
      await expect(investmentsRepository(ctx).remove(holding.id)).rejects.toMatchObject({
        code: "investment.disposal-delete",
      });
      await expect(
        investmentsRepository(ctx).update(holding.id, { disposals: undefined }),
      ).rejects.toMatchObject({ code: "investment.disposal-edit" });
      await expect(
        investmentsRepository(ctx).update(holding.id, {
          acquisition: {
            ...holding.acquisition!,
            lots: [
              {
                ...holding.acquisition!.lots[0]!,
                grossAmountMinor: 311,
              },
            ],
          },
        }),
      ).rejects.toMatchObject({ code: "investment.disposal-edit" });

      const wrongCost = structuredClone(payload);
      wrongCost.investments[0].disposals[0].allocations[0].costMinor++;
      expect(parseV2Backup(wrongCost).ok).toBe(false);
      const missingReciprocalLink = structuredClone(payload);
      delete missingReciprocalLink.transactions[0].investmentDisposal;
      expect(parseV2Backup(missingReciprocalLink).ok).toBe(false);
      const wrongHolding = structuredClone(payload);
      wrongHolding.investments[0].disposals[0].investmentId = newId();
      expect(parseV2Backup(wrongHolding).ok).toBe(false);
    } finally {
      await source.destroy();
      await target.destroy();
    }
  });

  it("explicitly links an existing compatible credit without booking a second credit", async () => {
    await withTestDatabase(async (db) => {
      const { bank, holding } = setup();
      await db.accounts.add(bank);
      await db.investments.add(holding);
      const ctx = createRepoContext(db, { now });
      const repo = transactionsRepository(ctx);
      const credit = await repo.create({
        type: "income",
        accountId: bank.id,
        amountMinor: netProceeds,
        localDate: "2026-06-17",
        occurredAt: startOfLocalDayInstant("2026-06-17"),
        note: "Synthetic settlement",
        isSplit: false,
        isCardPaymentSettlement: false,
        isLendingRepayment: false,
      });
      const input = sale(holding, { kind: "linked", accountId: bank.id, transactionId: credit.id });
      expect(await recordInvestmentDisposal(ctx, { ...input, quantity: "2" })).toMatchObject({
        ok: false,
      });
      await db.recurringOccurrences.add({
        id: newId(),
        createdAt: now(),
        updatedAt: now(),
        deviceId: "synthetic",
        dueDate: disposedOn,
        expectedAmountMinor: netProceeds,
        isPaid: false,
        isBounced: false,
        linkedTransactionId: credit.id,
      });
      expect(await recordInvestmentDisposal(ctx, input)).toMatchObject({
        ok: false,
        error: { code: "investment.disposal-link" },
      });
      expect((await db.transactions.get(credit.id))?.investmentDisposal).toBeUndefined();
      expect((await db.investments.get(holding.id))?.disposals).toBeUndefined();
      await db.recurringOccurrences.clear();

      const result = await recordInvestmentDisposal(ctx, input);
      expect(result).toMatchObject({
        ok: true,
        value: {
          proceeds: {
            kind: "linked",
            transactionId: credit.id,
            accountId: bank.id,
          },
        },
      });
      expect(await recordInvestmentDisposal(ctx, input)).toEqual(result);
      expect(await db.transactions.count()).toBe(1);
      expect((await db.accounts.get(bank.id))?.balanceMinor).toBe(initialBalance + netProceeds);
      expect(flowTotals(await db.transactions.toArray()).incomeMinor).toBe(0);
      expect(await db.events.toArray()).toEqual([
        expect.objectContaining({
          sourceId: credit.id,
          type: "investmentProceeds",
          amountMinor: netProceeds,
          localDate: "2026-06-17",
        }),
      ]);
      const other = sale(holding, { kind: "linked", accountId: bank.id, transactionId: credit.id });
      expect(await recordInvestmentDisposal(ctx, other)).toMatchObject({ ok: false });
      expect((await db.investments.get(holding.id))?.disposals).toHaveLength(1);
    });
  });

  it("rolls back the written holding, transaction and balance when financial event creation fails", async () => {
    await withTestDatabase(async (db) => {
      const { bank, holding } = setup();
      await db.accounts.add(bank);
      await db.investments.add(holding);
      const ctx = createRepoContext(db, { now });
      const input = sale(holding, { kind: "funded", accountId: bank.id });
      let attemptedEvent = false;
      const failEventWrite = () => {
        attemptedEvent = true;
        throw Error("synthetic failure after proceeds balance and transaction writes");
      };
      db.events.hook("creating", failEventWrite);
      expect(await recordInvestmentDisposal(ctx, input)).toMatchObject({ ok: false });
      expect(attemptedEvent).toBe(true);
      expect(await db.investments.get(holding.id)).toEqual(holding);
      expect(investmentPosition((await db.investments.get(holding.id))!, disposedOn)).toMatchObject(
        {
          ok: true,
          value: { quantity: "2", remainingCostMinor: 315 },
        },
      );
      expect(await db.accounts.get(bank.id)).toEqual(bank);
      expect(await db.transactions.count()).toBe(0);
      expect(await db.events.count()).toBe(0);
      db.events.hook("creating").unsubscribe(failEventWrite);
      expect((await recordInvestmentDisposal(ctx, input)).ok).toBe(true);
    });
  });

  it("rejects a transaction ID collision, an ineligible account and an overflowing balance", async () => {
    await withTestDatabase(async (db) => {
      const { bank, holding } = setup();
      const card = account({ type: "creditCard" });
      const maxed = account({ balanceMinor: Number.MAX_SAFE_INTEGER });
      await db.accounts.bulkAdd([bank, card, maxed]);
      await db.investments.add(holding);
      const ctx = createRepoContext(db, { now });
      const id = newId();
      const unrelated = transaction({ id, accountId: bank.id });
      await db.transactions.add(unrelated);
      expect(
        await recordInvestmentDisposal(ctx, {
          ...sale(holding, { kind: "funded", accountId: bank.id }),
          id,
        }),
      ).toMatchObject({ ok: false });
      expect(await db.transactions.get(id)).toEqual(unrelated);
      expect(
        await recordInvestmentDisposal(ctx, sale(holding, { kind: "funded", accountId: card.id })),
      ).toMatchObject({ ok: false, error: { code: "investment.disposal-account" } });
      expect(
        await recordInvestmentDisposal(ctx, sale(holding, { kind: "funded", accountId: maxed.id })),
      ).toMatchObject({ ok: false, error: { code: "investment.disposal-overflow" } });
      expect(await db.investments.get(holding.id)).toEqual(holding);
      expect(await db.accounts.get(bank.id)).toEqual(bank);
      expect(await db.events.count()).toBe(0);
    });
  });

  it("blocks backdated purchases that would change confirmed FIFO and allows later purchases", async () => {
    await withTestDatabase(async (db) => {
      const { bank, holding } = setup();
      await db.accounts.add(bank);
      await db.investments.add(holding);
      const ctx = createRepoContext(db, { now });
      expect((await recordInvestmentDisposal(ctx, sale(holding))).ok).toBe(true);
      const purchase = {
        id: newId(),
        investmentId: holding.id,
        acquiredOn: "2026-01-01",
        quantity: "0.5",
        unitPriceDecimal: "10",
        directCharges: { complete: true, items: [] },
        payment: { kind: "funded", accountId: bank.id } as const,
      };
      expect(await recordInvestmentPurchase(ctx, purchase)).toMatchObject({
        ok: false,
        error: { code: "investment.disposal-allocation" },
      });
      expect(await db.transactions.count()).toBe(0);
      expect(await db.events.count()).toBe(0);
      expect(await db.accounts.get(bank.id)).toEqual(bank);
      const after = (await db.investments.get(holding.id))!;
      expect(after.acquisition).toEqual(holding.acquisition);
      expect(after.disposals).toHaveLength(1);

      expect(
        (await recordInvestmentPurchase(ctx, { ...purchase, acquiredOn: "2026-06-17" })).ok,
      ).toBe(true);
      const updated = (await db.investments.get(holding.id))!;
      expect(updated.disposals).toEqual(after.disposals);
      expect(updated.acquisition?.lots).toHaveLength(2);
      expect(investedValueMinor(updated, [])).toBe(9500);
    });
  });

  it("serializes competing local sales and rejects a stale explicit confirmation", async () => {
    await withTestDatabase(async (db) => {
      const { bank, holding } = setup();
      await db.accounts.add(bank);
      await db.investments.add(holding);
      const ctx = createRepoContext(db, { now });
      const stale = sale(holding);
      const normalized = normalizeDisposalEvidence(stale);
      if (!normalized.ok) throw Error(normalized.error.message);
      const preview = previewInvestmentDisposal(holding, normalized.value);
      if (!preview.ok) throw Error(preview.error.message);

      const inputs = [sale(holding), sale(holding)].map((item) => ({ ...item, quantity: "1.5" }));
      const results = await Promise.all(inputs.map((item) => recordInvestmentDisposal(ctx, item)));
      expect(results.filter(({ ok }) => ok)).toHaveLength(1);
      expect(results.find(({ ok }) => !ok)).toMatchObject({
        error: { code: "investment.disposal-insufficient" },
      });

      expect(
        await recordInvestmentDisposal(ctx, { ...stale, quantity: "0.5" }, preview.value),
      ).toMatchObject({ ok: false, error: { code: "investment.disposal-preview" } });
      expect((await db.investments.get(holding.id))?.disposals).toHaveLength(1);
    });
  });
});
