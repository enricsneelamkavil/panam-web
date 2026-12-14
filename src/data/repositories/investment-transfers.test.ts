import { describe, expect, it } from "vitest";
import { startOfLocalDayInstant } from "@/domain/dates";
import type {
  DisposalEvidence,
  Investment,
  InvestmentLot,
  InvestmentTransferEvidence,
} from "@/domain/models/entities";
import { flowTotals, netWorthBreakdown } from "@/domain/services/aggregation";
import {
  investmentPosition,
  previewInvestmentTransfer,
} from "@/domain/services/investment-disposals";
import {
  investedValueMinor,
  investmentMarketValue,
  investmentReturns,
} from "@/domain/services/investment";
import { valuationConflictState } from "@/domain/services/investment-valuation";
import { account, investment } from "@/domain/testing/factories";
import { newId } from "@/lib/ids";
import { exportV1Backup } from "../backup/v1-export";
import { exportV2Backup, parseV2Backup } from "../backup/v2";
import { importV2Backup } from "../backup/restore";
import { recordInvestmentDistribution } from "../investment-distributions";
import { withTestDatabase } from "../testing/harness";
import { accountsRepository } from "./accounts";
import { confirmInvestmentUnits, recordInvestmentDisposal } from "./investment-disposals";
import { investmentsRepository } from "./investments";
import { createRepoContext, type RepoContext } from "./run";

const isin = "INE009A01029";
const transferredOn = "2026-06-15";
const today = "2026-06-20";
const lotA: InvestmentLot = {
  id: "lot-a",
  acquiredOn: "2026-01-10",
  quantity: "3.000000000001",
  grossAmountMinor: 100,
  sourceEvidence: "Synthetic contract note",
  directCharges: {
    complete: true,
    items: [
      { description: "Brokerage", amountMinor: 2 },
      { description: "Exchange fee", amountMinor: 1 },
    ],
  },
};
const lotB: InvestmentLot = {
  id: "lot-b",
  acquiredOn: "2026-02-10",
  quantity: "2",
  grossAmountMinor: 59,
  directCharges: { complete: true, items: [{ description: "Brokerage", amountMinor: 1 }] },
};

async function seed(ctx: RepoContext, lots: readonly InvestmentLot[] = [lotB, lotA]) {
  const accounts = [account({ balanceMinor: 90_000 }), account({ balanceMinor: 10_000 })];
  const source = investment({
    isin,
    accountId: accounts[0]!.id,
    acquisition: { lots, quantityComplete: true, costComplete: false },
  });
  const destination = investment({ isin, accountId: accounts[1]!.id, amountMinor: 0 });
  await ctx.db.accounts.bulkAdd(accounts);
  await ctx.db.investments.bulkAdd([source, destination]);
  return { accounts, source, destination, repo: investmentsRepository(ctx) };
}

const transfer = (
  source: Investment,
  destination: Investment,
  quantity: string,
): InvestmentTransferEvidence => ({
  id: newId(),
  sourceId: source.id,
  destinationId: destination.id,
  transferredOn,
  quantity,
  ...(destination.acquisition ? {} : { destinationStartsEmpty: true }),
});

const sale = (
  holding: Investment,
  quantity: string,
  disposedOn = transferredOn,
): DisposalEvidence => ({
  id: newId(),
  investmentId: holding.id,
  disposedOn,
  quantity,
  grossAmountMinor: 200,
  directCharges: [],
  proceeds: { kind: "historical" },
});

function unwrap<T>(result: { ok: true; value: T } | { ok: false; error: { message: string } }): T {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

function position(holding: Investment, on = today) {
  return unwrap(investmentPosition(holding, on));
}

const options = { now: () => startOfLocalDayInstant(today) };

describe("same-owner investment transfers", () => {
  it("allocates fractional FIFO across lots after a same-day sale, conserves every paise, and disposes oldest incoming units first", async () => {
    await withTestDatabase(async (db) => {
      const ctx = createRepoContext(db, options);
      const { source, destination: target, accounts, repo } = await seed(ctx);
      const destination: Investment = {
        ...target,
        amountMinor: 20,
        acquisition: {
          quantityComplete: true,
          costComplete: true,
          lots: [
            {
              id: "destination-lot",
              acquiredOn: "2026-01-20",
              quantity: "1",
              grossAmountMinor: 20,
              directCharges: { complete: true, items: [] },
            },
          ],
        },
      };
      await repo.put(destination);
      const earlier = unwrap(await recordInvestmentDisposal(ctx, sale(source, "1")));
      expect(earlier.allocatedCostMinor).toBe(34);
      const sold = (await repo.get(source.id))!;
      const first = transfer(sold, destination, "2.5");
      const plan = unwrap(previewInvestmentTransfer(sold, destination, first));
      expect(plan.transfer.sourceDisposalCount).toBe(1);
      expect(plan.transfer.allocations).toEqual([
        {
          lotId: lotA.id,
          acquiredOn: lotA.acquiredOn,
          quantity: "2.000000000001",
          grossAmountMinor: 67,
          directCharges: {
            complete: true,
            items: [
              { description: "Brokerage", amountMinor: 1 },
              { description: "Exchange fee", amountMinor: 1 },
            ],
          },
        },
        {
          lotId: lotB.id,
          acquiredOn: lotB.acquiredOn,
          quantity: "0.499999999999",
          grossAmountMinor: 15,
          directCharges: { complete: true, items: [{ description: "Brokerage", amountMinor: 0 }] },
        },
      ]);
      expect(unwrap(await repo.recordTransfer(first, plan.transfer))).toEqual(plan.transfer);
      const sourcePartial = (await repo.get(source.id))!;
      const destinationPartial = (await repo.get(destination.id))!;
      expect(position(sourcePartial)).toMatchObject({
        quantity: "1.500000000001",
        remainingCostMinor: 45,
      });
      expect(position(destinationPartial)).toMatchObject({
        quantity: "3.5",
        remainingCostMinor: 104,
      });
      const final = transfer(sourcePartial, destinationPartial, "1.500000000001");
      const finalPlan = unwrap(previewInvestmentTransfer(sourcePartial, destinationPartial, final));
      expect(finalPlan.transfer.allocations[0]).toMatchObject({
        grossAmountMinor: 44,
        directCharges: { items: [{ description: "Brokerage", amountMinor: 1 }] },
      });
      unwrap(await repo.recordTransfer(final, finalPlan.transfer));

      const sourceAfter = (await repo.get(source.id))!;
      const destinationAfter = (await repo.get(destination.id))!;
      expect(position(sourceAfter)).toMatchObject({
        quantity: "0",
        remainingCostMinor: 0,
        disposalCount: 1,
      });
      expect(position(destinationAfter)).toMatchObject({
        quantity: "5.000000000001",
        remainingCostMinor: 149,
        disposalCount: 0,
      });
      expect(position(sourceAfter, "2026-06-14")).toMatchObject({
        quantity: "5.000000000001",
        remainingCostMinor: 163,
      });
      expect(position(destinationAfter, "2026-06-14")).toMatchObject({
        quantity: "1",
        remainingCostMinor: 20,
      });
      expect(sourceAfter.acquisition).toEqual(source.acquisition);
      expect(sourceAfter.disposals).toEqual([earlier]);
      expect(destinationAfter.acquisition).toEqual(destination.acquisition);
      expect(investedValueMinor(sourceAfter, []) + investedValueMinor(destinationAfter, [])).toBe(
        investedValueMinor(source, []) + investedValueMinor(destination, []),
      );
      expect(await db.accounts.bulkGet(accounts.map(({ id }) => id))).toEqual(accounts);
      expect(netWorthBreakdown(await db.accounts.toArray()).netWorthMinor).toBe(100_000);
      expect(flowTotals(await db.transactions.toArray())).toMatchObject({
        incomeMinor: 0,
        netExpenseMinor: 0,
      });
      expect(await db.transactions.count()).toBe(0);
      const afterSale = unwrap(await recordInvestmentDisposal(ctx, sale(destination, "2.5")));
      expect(afterSale.allocations).toEqual([
        { lotId: `transfer:${first.id}:0`, quantity: "2.000000000001", costMinor: 69 },
        { lotId: "destination-lot", quantity: "0.499999999999", costMinor: 10 },
      ]);
      expect(afterSale.realizedGainMinor).toBe(121);
    });
  });

  it("moves known units with unknown cost, preserving confirmed charge fragments and unknown gain", async () => {
    await withTestDatabase(async (db) => {
      const ctx = createRepoContext(db, options);
      const unknown = {
        id: "incomplete-cost",
        acquiredOn: lotA.acquiredOn,
        quantity: "2",
        directCharges: {
          complete: false,
          items: [{ description: "Known commission", amountMinor: 3 }],
        },
      };
      const { source, destination, repo } = await seed(ctx, [unknown]);
      const input = transfer(source, destination, "1");
      const plan = unwrap(previewInvestmentTransfer(source, destination, input));
      expect(plan.transfer.allocations[0]).toEqual({
        lotId: unknown.id,
        acquiredOn: unknown.acquiredOn,
        quantity: "1",
        directCharges: {
          complete: false,
          items: [{ description: "Known commission", amountMinor: 2 }],
        },
      });
      expect(position(plan.sourceAfter).remainingCostMinor).toBeUndefined();
      expect(position(plan.destinationAfter).remainingCostMinor).toBeUndefined();
      unwrap(await repo.recordTransfer(input, plan.transfer));
      const final = transfer(plan.sourceAfter, plan.destinationAfter, "1");
      const finalPlan = unwrap(
        previewInvestmentTransfer(plan.sourceAfter, plan.destinationAfter, final),
      );
      expect(finalPlan.transfer.allocations[0]?.directCharges?.items[0]?.amountMinor).toBe(1);
      unwrap(await repo.recordTransfer(final, finalPlan.transfer));
      const disposed = unwrap(await recordInvestmentDisposal(ctx, sale(destination, "2")));
      expect(disposed.allocations.every(({ costMinor }) => costMinor === undefined)).toBe(true);
      expect(disposed.realizedGainMinor).toBeUndefined();
    });
  });

  it("receives exact lots into incomplete holdings while leaving their starting quantity unconfirmed", async () => {
    await withTestDatabase(async (db) => {
      const ctx = createRepoContext(db, options);
      const { source, destination, repo } = await seed(ctx, [lotA]);
      const native = { ...lotB, id: "existing-destination-lot" };
      const target = {
        ...destination,
        acquisition: { quantityComplete: false, costComplete: false, lots: [native] },
      };
      await repo.put(target);
      const input = transfer(source, target, "1");
      const plan = unwrap(previewInvestmentTransfer(source, target, input));
      unwrap(await repo.recordTransfer(input, plan.transfer));
      const received = (await repo.get(destination.id))!;
      expect(received.acquisition).toEqual(target.acquisition);
      expect(received.transfers?.[0]?.allocations[0]?.quantity).toBe("1");
      expect(investmentPosition(received, today)).toMatchObject({
        ok: false,
        error: { code: "investment.disposal-incomplete" },
      });
      expect(await recordInvestmentDisposal(ctx, sale(received, "1"))).toMatchObject({
        ok: false,
        error: { code: "investment.disposal-incomplete" },
      });
      const exportText = await exportV2Backup(db);
      expect(parseV2Backup(JSON.parse(exportText)).ok).toBe(true);
      unwrap(await confirmInvestmentUnits(ctx, destination.id, [native]));
      expect(position((await repo.get(destination.id))!)).toMatchObject({
        quantity: "3",
        remainingCostMinor: 94,
      });
      const disposal = unwrap(await recordInvestmentDisposal(ctx, sale(received, "1")));
      expect(disposal.allocations).toEqual([
        { lotId: `transfer:${input.id}:0`, quantity: "1", costMinor: 34 },
      ]);
    });
  });

  it("preserves dividend reinvestment provenance and moves its basis without another distribution or cash event", async () => {
    await withTestDatabase(async (db) => {
      const ctx = createRepoContext(db, options);
      const { source, destination, repo } = await seed(ctx, [lotB]);
      const dividend = unwrap(
        await recordInvestmentDistribution(ctx, {
          id: newId(),
          investmentId: source.id,
          occurredOn: "2026-04-20",
          kind: "cashDividend",
          grossAmountMinor: 50,
          withheldAmountMinor: 10,
          netAmountMinor: 40,
          proceeds: { kind: "historical" },
          reinvestment: {
            lotId: newId(),
            acquiredOn: "2026-04-20",
            quantity: "1",
            unitPriceDecimal: "0.4",
            costMinor: 40,
          },
        }),
      );
      const recorded = (await repo.get(source.id))!;
      const reinvestment = dividend.reinvestment!;
      await repo.put({
        ...recorded,
        acquisition: {
          ...recorded.acquisition!,
          lots: [
            ...recorded.acquisition!.lots,
            {
              id: reinvestment.lotId,
              acquiredOn: reinvestment.acquiredOn,
              quantity: reinvestment.quantity,
              unitPriceDecimal: reinvestment.unitPriceDecimal,
              directCharges: { complete: true, items: [] },
              purchase: { kind: "historical" },
              reinvestmentFrom: dividend.id,
            },
          ],
        },
      });
      const before = (await repo.get(source.id))!;
      const beforeEvents = await db.events.toArray();
      const input = transfer(before, destination, "3");
      const plan = unwrap(previewInvestmentTransfer(before, destination, input));
      unwrap(await repo.recordTransfer(input, plan.transfer));
      const after = (await repo.get(source.id))!;
      expect(after.distributions).toEqual([dividend]);
      expect(
        after.acquisition?.lots.find(({ reinvestmentFrom }) => reinvestmentFrom === dividend.id),
      ).toEqual(before.acquisition?.lots.at(-1));
      expect(plan.transfer.allocations.at(-1)).toMatchObject({
        lotId: dividend.reinvestment!.lotId,
        grossAmountMinor: 40,
      });
      expect(plan.destinationAfter.distributions).toBeUndefined();
      expect(position(plan.destinationAfter).remainingCostMinor).toBe(100);
      expect(investedValueMinor(after, []) + investedValueMinor(plan.destinationAfter, [])).toBe(
        investedValueMinor(before, []),
      );
      expect(await db.transactions.count()).toBe(0);
      expect(await db.events.toArray()).toEqual(beforeEvents);
    });
  });

  it("invalidates stale valuations on both sides and keeps valuation evidence and MD15 resolution semantics", async () => {
    await withTestDatabase(async (db) => {
      const ctx = createRepoContext(db, options);
      const { source, destination, repo } = await seed(ctx, [lotB]);
      const earlier = {
        id: "previous",
        valuationDate: "2026-06-10",
        marketValueMinor: 800,
        confirmed: true,
      };
      const latest = {
        id: "latest",
        valuationDate: transferredOn,
        marketValueMinor: 700,
        confirmed: true,
      };
      const before = {
        ...source,
        currentValueMinor: 700,
        lastValuationDate: transferredOn,
        valuations: [earlier, latest],
      };
      const target = {
        ...destination,
        currentValueMinor: 80,
        acquisition: {
          quantityComplete: true,
          costComplete: true,
          lots: [{ ...lotB, id: "destination-acquisition" }],
        },
      };
      await repo.put(before);
      await repo.put(target);
      const input = transfer(before, target, "1");
      const preview = unwrap(previewInvestmentTransfer(before, target, input));
      unwrap(await repo.recordTransfer(input, preview.transfer));
      const { sourceAfter, destinationAfter } = preview;
      expect(investmentMarketValue(sourceAfter, "2026-06-14")).toBe(800);
      expect(investmentMarketValue(destinationAfter, "2026-06-14")).toBe(80);
      expect(investmentMarketValue(sourceAfter, today)).toBeUndefined();
      expect(investmentMarketValue(destinationAfter, today)).toBeUndefined();
      expect(sourceAfter.valuations).toEqual([earlier, latest]);
      const newValuation = {
        ...latest,
        id: "new",
        valuationDate: "2026-06-16",
        marketValueMinor: 145,
      };
      const other = { ...newValuation, id: "other", marketValueMinor: 150 };
      const conflict = {
        ...sourceAfter,
        valuations: [...sourceAfter.valuations!, newValuation, other],
      };
      expect(valuationConflictState(conflict, today).kind).toBe("unresolved");
      expect(investmentMarketValue(conflict, today)).toBeUndefined();
      const resolved = {
        ...conflict,
        valuationConflict: {
          valuationDate: newValuation.valuationDate,
          resolved: true,
          resolvedValuationId: newValuation.id,
          resolvedMarketValueMinor: 145,
          conflictingAmounts: [145, 150],
        },
      };
      expect(investmentMarketValue(resolved, today)).toBe(145);
      expect(investmentReturns(resolved, [], today)).toMatchObject({
        investedMinor: 30,
        absoluteReturnMinor: 115,
      });
    });
  });

  it("validates replay, starting units, security, target and preview, and protects linked records", async () => {
    await withTestDatabase(async (db) => {
      const ctx = createRepoContext(db, options);
      const { source, destination, accounts, repo } = await seed(ctx);
      const input = transfer(source, destination, "1");
      const plan = unwrap(previewInvestmentTransfer(source, destination, input));
      expect(previewInvestmentTransfer(source, destination, { ...input, quantity: "6" }).ok).toBe(
        false,
      );
      expect(
        previewInvestmentTransfer(source, { ...destination, isin: "INE467B01029" }, input).ok,
      ).toBe(false);
      expect(
        previewInvestmentTransfer(source, { ...destination, accountId: source.accountId! }, input)
          .ok,
      ).toBe(false);
      expect(
        previewInvestmentTransfer(source, source, { ...input, destinationId: source.id }).ok,
      ).toBe(false);
      const { destinationStartsEmpty, ...unconfirmed } = input;
      expect(destinationStartsEmpty).toBe(true);
      expect(
        unwrap(previewInvestmentTransfer(source, destination, unconfirmed)).destinationAfter
          .acquisition,
      ).toBeUndefined();
      expect(
        previewInvestmentTransfer(
          { ...source, acquisition: { ...source.acquisition!, quantityComplete: false } },
          destination,
          input,
        ).ok,
      ).toBe(false);
      expect(
        await repo.recordTransfer({ ...input, destinationId: "unknown" }, plan.transfer),
      ).toMatchObject({
        ok: false,
        error: { code: "investment.transfer-target" },
      });
      expect(await repo.recordTransfer(input, { ...plan.transfer, allocations: [] })).toMatchObject(
        {
          ok: false,
          error: { code: "investment.transfer-preview" },
        },
      );
      const confirmed = await repo.recordTransfer(input, plan.transfer);
      expect(confirmed.ok).toBe(true);
      expect(await repo.recordTransfer({ ...input, quantity: "01.00" }, plan.transfer)).toEqual(
        confirmed,
      );
      expect(await repo.recordTransfer({ ...input, quantity: "2" }, plan.transfer)).toMatchObject({
        ok: false,
        error: { code: "investment.transfer-replay" },
      });
      expect(await repo.recordTransfer(input, { ...plan.transfer, allocations: [] })).toMatchObject(
        {
          ok: false,
          error: { code: "investment.transfer-replay" },
        },
      );
      await expect(repo.remove(source.id)).rejects.toMatchObject({
        code: "investment.transfer-delete",
      });
      await expect(repo.remove(destination.id)).rejects.toMatchObject({
        code: "investment.transfer-delete",
      });
      await expect(repo.update(destination.id, { isin: undefined })).rejects.toMatchObject({
        code: "investment.transfer-edit",
      });
      await expect(
        repo.update(source.id, {
          acquisition: {
            ...source.acquisition!,
            lots: [lotB, { ...lotA, sourceEvidence: "Changed" }],
          },
        }),
      ).rejects.toMatchObject({ code: "investment.transfer-edit" });
      await expect(accountsRepository(ctx).remove(accounts[1]!.id)).rejects.toMatchObject({
        code: "investment.transfer-account",
      });
      expect((await repo.update(source.id, { note: "Reviewed" }))?.transfers).toEqual([
        plan.transfer,
      ]);
    });
  });

  it("rolls back the source write when the destination write fails", async () => {
    await withTestDatabase(async (db) => {
      const ctx = createRepoContext(db, options);
      const { source, destination, repo } = await seed(ctx);
      const input = transfer(source, destination, "1");
      const plan = unwrap(previewInvestmentTransfer(source, destination, input));
      const writes: string[] = [];
      db.investments.hook("updating", (_updates, id) => {
        writes.push(id);
        if (id === destination.id) throw Error("Forced intermediate write failure");
      });
      expect(await repo.recordTransfer(input, plan.transfer)).toMatchObject({
        ok: false,
        error: { code: "investment.transfer-save" },
      });
      expect(writes).toEqual([source.id, destination.id]);
      expect(await repo.get(source.id)).toEqual(source);
      expect(await repo.get(destination.id)).toEqual(destination);
      expect(await db.transactions.count()).toBe(0);
      expect(await db.events.count()).toBe(0);
    });
  });

  it("serializes concurrent transfer and disposal commands against the same available units", async () => {
    await withTestDatabase(async (db) => {
      const ctx = createRepoContext(db, options);
      const { source, destination, repo } = await seed(ctx, [lotB]);
      const other = { ...destination, id: newId() };
      await db.investments.add(other);
      const first = transfer(source, destination, "1.5");
      const second = transfer(source, other, "1.5");
      const firstPlan = unwrap(previewInvestmentTransfer(source, destination, first));
      const secondPlan = unwrap(previewInvestmentTransfer(source, other, second));
      const results = await Promise.all([
        repo.recordTransfer(first, firstPlan.transfer),
        repo.recordTransfer(second, secondPlan.transfer),
        recordInvestmentDisposal(ctx, sale(source, "1.5")),
      ]);
      expect(results.filter(({ ok }) => ok)).toHaveLength(1);
      expect(position((await repo.get(source.id))!).quantity).toBe("0.5");
    });
  });

  it("restores both transfer links into a fresh V2 database and rejects V1 export and broken V2 links", async () => {
    await withTestDatabase(async (db) => {
      const ctx = createRepoContext(db, options);
      const { source, destination, repo } = await seed(ctx);
      const input = transfer(source, destination, "2");
      const plan = unwrap(previewInvestmentTransfer(source, destination, input));
      unwrap(await repo.recordTransfer(input, plan.transfer));
      await expect(exportV1Backup(db)).rejects.toThrow(/confirmed investment transfers/i);
      const exported = JSON.parse(await exportV2Backup(db)) as { investments: Investment[] };
      await withTestDatabase(async (fresh) => {
        expect(await importV2Backup(fresh, exported)).toMatchObject({ ok: true });
        expect(await fresh.investments.toArray()).toEqual(await db.investments.toArray());
        expect(position((await fresh.investments.get(destination.id))!).quantity).toBe("2");
      });
      const broken = {
        ...exported,
        investments: exported.investments.map((holding) =>
          holding.id === destination.id ? { ...holding, transfers: undefined } : holding,
        ),
      };
      expect(parseV2Backup(JSON.parse(JSON.stringify(broken))).ok).toBe(false);
      const forged = {
        ...exported,
        investments: exported.investments.map((holding) => ({
          ...holding,
          transfers: [
            {
              ...plan.transfer,
              allocations: plan.transfer.allocations.map((allocation) => ({
                ...allocation,
                grossAmountMinor: 0,
              })),
            },
          ],
        })),
      };
      expect(parseV2Backup(forged).ok).toBe(false);
    });
  });
});
