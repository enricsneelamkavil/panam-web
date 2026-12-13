import { describe, expect, it } from "vitest";
import type {
  DisposalEvidence,
  Investment,
  InvestmentDisposal,
  InvestmentLot,
} from "../models/entities";
import { investment } from "../testing/factories";
import { investmentMarketValue, investmentReturns, investedValueMinor } from "./investment";
import {
  investmentPosition,
  previewInvestmentDisposal,
  validateInvestmentDisposals,
} from "./investment-disposals";
import { makeValuation } from "./investment-valuation";

const saleDate = "2026-06-10";
const laterDate = "2026-06-11";

function lot(
  id: string,
  quantity: string,
  grossAmountMinor?: number,
  acquiredOn = "2026-06-01",
): InvestmentLot {
  return {
    id,
    quantity,
    acquiredOn,
    ...(grossAmountMinor === undefined ? {} : { grossAmountMinor }),
    directCharges: { complete: true, items: [] },
  };
}

function holding(lots: InvestmentLot[], overrides: Partial<Investment> = {}) {
  return investment({
    amountMinor: 98_765,
    acquisition: {
      lots,
      quantityComplete: true,
      costComplete: lots.every((item) => item.grossAmountMinor !== undefined),
    },
    ...overrides,
  });
}

function evidence(inv: Investment, input: Partial<DisposalEvidence> = {}): DisposalEvidence {
  return {
    id: `sale-${(inv.disposals?.length ?? 0) + 1}`,
    investmentId: inv.id,
    quantity: "1",
    disposedOn: saleDate,
    grossAmountMinor: 1000,
    directCharges: [],
    proceeds: { kind: "historical" },
    ...input,
  };
}

function append(inv: Investment, input: Partial<DisposalEvidence> = {}): InvestmentDisposal {
  const result = previewInvestmentDisposal(inv, evidence(inv, input));
  if (!result.ok) throw Error(result.error.message);
  inv.disposals = [...(inv.disposals ?? []), result.value];
  return result.value;
}

describe("confirmed FIFO disposal evidence", () => {
  it("uses acquisition date and ordinal lot IDs, spans lots, and ignores another holding with the same ISIN", () => {
    const inv = holding(
      [
        lot("a", "3", 300),
        lot("Z", "2", 500),
        lot("old", "0.25", 100, "2026-05-31"),
        lot("future", "100", 1000, laterDate),
      ],
      { isin: "INE123A01016" },
    );
    const unrelated = holding([lot("another", "100", 0)], { isin: inv.isin! });
    const original = structuredClone(inv.acquisition);
    const sold = append(inv, { quantity: "3" });
    expect(sold.allocations).toEqual([
      { lotId: "old", quantity: "0.25", costMinor: 100 },
      { lotId: "Z", quantity: "2", costMinor: 500 },
      { lotId: "a", quantity: "0.75", costMinor: 75 },
    ]);
    expect(sold.realizedGainMinor).toBe(325);
    expect(inv.acquisition).toEqual(original);
    expect(investmentPosition(inv, saleDate)).toMatchObject({
      ok: true,
      value: {
        quantity: "2.25",
        remainingCostMinor: 225,
        knownRealizedGainMinor: 325,
      },
    });
    expect(
      previewInvestmentDisposal(inv, evidence(inv, { quantity: "2.250000000001" })),
    ).toMatchObject({ ok: false, error: { code: "investment.disposal-insufficient" } });
    expect(
      previewInvestmentDisposal(inv, evidence(unrelated, { id: "different-holding-sale" })),
    ).toMatchObject({ ok: false, error: { code: "investment.disposal-evidence" } });
    expect(
      previewInvestmentDisposal(inv, evidence(inv, { disposedOn: laterDate, quantity: "102.25" }))
        .ok,
    ).toBe(true);
  });

  it("conserves an indivisible paise across sequential fractional sales and final residual", () => {
    const inv = holding([lot("indivisible", "0.75", 1)]);
    const allocated = [];
    const remaining = [];
    for (const quantity of ["0.25", "0.25", "0.25"]) {
      allocated.push(append(inv, { quantity }).allocatedCostMinor);
      const position = investmentPosition(inv, saleDate);
      if (!position.ok) throw Error(position.error.message);
      remaining.push([position.value.quantity, position.value.remainingCostMinor]);
    }
    expect(allocated).toEqual([0, 1, 0]);
    expect(remaining).toEqual([
      ["0.5", 1],
      ["0.25", 0],
      ["0", 0],
    ]);
    expect(validateInvestmentDisposals(inv).ok).toBe(true);
  });

  it("allocates large safe basis exactly and rejects gross, charges and realized-total overflow", () => {
    const maximum = Number.MAX_SAFE_INTEGER;
    const inv = holding([lot("large", "2", maximum)]);
    expect(append(inv, { grossAmountMinor: maximum }).allocatedCostMinor).toBe(
      4_503_599_627_370_496,
    );
    expect(append(inv, { grossAmountMinor: 0 }).allocatedCostMinor).toBe(4_503_599_627_370_495);

    const free = holding([lot("free", "3", 0)]);
    append(free, { grossAmountMinor: maximum });
    expect(previewInvestmentDisposal(free, evidence(free, { grossAmountMinor: 1 }))).toMatchObject({
      ok: false,
      error: { code: "investment.disposal-overflow" },
    });
    expect(
      previewInvestmentDisposal(free, evidence(free, { unitPriceDecimal: "999999999999999" })),
    ).toMatchObject({ ok: false, error: { code: "investment.gross-overflow" } });
    expect(
      previewInvestmentDisposal(
        free,
        evidence(free, {
          directCharges: [
            { description: "Brokerage", amountMinor: maximum },
            { description: "Fees", amountMinor: 1 },
          ],
        }),
      ).ok,
    ).toBe(false);
  });

  it("includes acquisition charges, reconciles gross explicitly, and reports loss, gain and break-even", () => {
    const inv = holding([
      {
        ...lot("direct", "3", 2100),
        directCharges: {
          complete: true,
          items: [{ description: "Acquisition fee", amountMinor: 150 }],
        },
      },
    ]);
    const source = {
      unitPriceDecimal: "8.125",
      grossAmountMinor: 800,
      directCharges: [
        { description: "Brokerage", amountMinor: 50 },
        { description: "Exchange fee", amountMinor: 25 },
      ],
    };
    expect(previewInvestmentDisposal(inv, evidence(inv, source))).toMatchObject({
      ok: false,
      error: { code: "investment.gross-mismatch" },
    });
    expect(append(inv, { ...source, confirmedGrossAmountMinor: 800 })).toMatchObject({
      calculatedGrossMinor: 813,
      authoritativeGrossMinor: 800,
      netProceedsMinor: 725,
      allocatedCostMinor: 750,
      realizedGainMinor: -25,
      directCharges: source.directCharges,
    });
    expect(append(inv, { ...source, confirmedGrossAmountMinor: 813 }).realizedGainMinor).toBe(-12);
    expect(append(inv, { grossAmountMinor: 750 }).realizedGainMinor).toBe(0);
    expect(append(holding([lot("cheap", "1", 1)]), { grossAmountMinor: 8 }).realizedGainMinor).toBe(
      7,
    );
  });

  it("distinguishes unknown basis from zero and keeps known remaining basis after the unknown lot is exhausted", () => {
    const inv = holding([lot("unknown", "1"), lot("zero", "1", 0)]);
    const unknown = append(inv);
    expect(unknown.allocations[0]).toEqual({ lotId: "unknown", quantity: "1" });
    expect(unknown).not.toHaveProperty("allocatedCostMinor");
    expect(unknown).not.toHaveProperty("realizedGainMinor");
    expect(investmentPosition(inv, saleDate)).toMatchObject({
      ok: true,
      value: { remainingCostMinor: 0 },
    });
    expect(append(inv, { grossAmountMinor: 10 })).toMatchObject({
      allocatedCostMinor: 0,
      realizedGainMinor: 10,
    });
    expect(investmentPosition(inv, saleDate)).toMatchObject({
      ok: true,
      value: {
        quantity: "0",
        knownRealizedGainMinor: 10,
        unknownRealizedCount: 1,
      },
    });
    const leftUnknown = holding([lot("a", "1", 0), lot("b", "1")]);
    append(leftUnknown);
    expect(investmentPosition(leftUnknown, saleDate)).toMatchObject({
      ok: true,
      value: {
        quantity: "1",
        remainingCostMinor: undefined,
      },
    });
  });

  it("rejects incomplete units, backdating that would change FIFO, and tampered calculations", () => {
    const inv = holding([lot("known", "3", 3)]);
    expect(
      previewInvestmentDisposal(
        { ...inv, acquisition: { ...inv.acquisition!, quantityComplete: false } },
        evidence(inv),
      ),
    ).toMatchObject({ ok: false, error: { code: "investment.disposal-incomplete" } });
    const sale = append(inv, { disposedOn: laterDate });
    expect(previewInvestmentDisposal(inv, evidence(inv))).toMatchObject({
      ok: false,
      error: { code: "investment.disposal-backdated" },
    });
    expect(
      validateInvestmentDisposals({
        ...inv,
        acquisition: {
          ...inv.acquisition!,
          lots: [...inv.acquisition!.lots, lot("earlier", "1", 1, "2026-01-01")],
        },
      }),
    ).toMatchObject({ ok: false, error: { code: "investment.disposal-allocation" } });
    expect(
      validateInvestmentDisposals({ ...inv, disposals: [{ ...sale, realizedGainMinor: 0 }] }).ok,
    ).toBe(false);
    expect(validateInvestmentDisposals({ ...inv, disposals: [sale, sale] })).toMatchObject({
      ok: false,
      error: { code: "investment.disposal-duplicate" },
    });
    expect(
      previewInvestmentDisposal(
        inv,
        evidence(inv, {
          disposedOn: laterDate,
          grossAmountMinor: 1,
          directCharges: [{ description: "Fee", amountMinor: 2 }],
        }),
      ),
    ).toMatchObject({ ok: false, error: { code: "investment.disposal-negative-net" } });
  });

  it("uses only a reliably dated remaining valuation and preserves contribution semantics and MD15", () => {
    const inv = holding([lot("one", "2", 1000)], {
      currentValueMinor: 1800,
      lastValuationDate: "2026-06-09",
    });
    append(inv, { grossAmountMinor: 650 });
    expect(investedValueMinor(inv, [])).toBe(98_765);
    expect(investmentReturns(inv, [], saleDate)).toBeNull();
    expect(investmentMarketValue(inv, saleDate)).toBeUndefined();

    const value = (id: string, valuationDate: string, marketValueMinor: number) =>
      makeValuation({ id, valuationDate, marketValueMinor, source: "synthetic", confirmed: true });
    inv.valuations = [value("same", saleDate, 850), value("later", laterDate, 900)];
    expect(investmentReturns(inv, [], saleDate)).toBeNull();
    expect(investmentReturns(inv, [], laterDate)).toEqual({
      investedMinor: 500,
      currentValueMinor: 900,
      absoluteReturnMinor: 400,
      percent: 80,
    });
    inv.valuations = [...inv.valuations, value("conflict", laterDate, 800)];
    expect(investmentReturns(inv, [], laterDate)).toBeNull();
    const resolved: Investment = {
      ...inv,
      valuationConflict: {
        valuationDate: laterDate,
        resolved: true,
        resolvedValuationId: "conflict",
        resolvedMarketValueMinor: 800,
        conflictingAmounts: [900, 800],
      },
    };
    expect(investmentReturns(resolved, [], laterDate)?.absoluteReturnMinor).toBe(300);
  });
});
