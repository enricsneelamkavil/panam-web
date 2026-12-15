import { describe, expect, it } from "vitest";

import type {
  Account,
  DisposalEvidence,
  Investment,
  InvestmentDisposal,
  InvestmentLot,
  InvestmentValuation,
} from "../models/entities";
import { investment, account } from "../testing/factories";
import { netWorthBreakdown } from "./aggregation";
import { makeValuation } from "./investment-valuation";
import { previewInvestmentDisposal } from "./investment-disposals";
import {
  investmentInclusiveNetWorth,
  type InvestmentInclusiveNetWorth,
} from "./investment-net-worth";

const today = "2026-12-15";

function valuation(overrides: {
  readonly id: string;
  readonly valuationDate: string;
  readonly marketValueMinor: number;
  readonly confirmed?: boolean;
  readonly source?: string;
}): InvestmentValuation {
  return makeValuation({
    id: overrides.id,
    source: overrides.source ?? undefined,
    valuationDate: overrides.valuationDate,
    marketValueMinor: overrides.marketValueMinor,
    confirmed: overrides.confirmed ?? true,
    createdAt: 1_772_000_000_000,
  });
}

function holdingWith(overrides: Partial<Investment>): Investment {
  return {
    ...investment({ id: "inv-1" }),
    ...overrides,
    valuations: overrides.valuations ?? [],
  };
}

function accountsWith(...balances: { type: Account["type"]; balanceMinor: number }[]): Account[] {
  return balances.map((b, index) =>
    account({ id: `acct-${index}`, type: b.type, balanceMinor: b.balanceMinor }),
  );
}

function summarize(result: InvestmentInclusiveNetWorth) {
  return {
    accountBased: result.accountBasedMinor,
    reliable: result.reliableInvestmentValueMinor,
    overlap: result.overlapAdjustmentMinor,
    inclusive: result.investmentInclusiveMinor,
    uncertain: result.uncertainInvestmentValueMinor,
    incomplete: result.incompleteValuation,
    conflicting: result.conflictingValuation,
  };
}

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

function holdingWithLots(
  lots: InvestmentLot[],
  overrides: Partial<Investment> = {},
): Investment {
  return investment({
    id: "inv-holding",
    amountMinor: 98_765,
    acquisition: {
      lots,
      quantityComplete: true,
      costComplete: lots.every((item) => item.grossAmountMinor !== undefined),
    },
    ...overrides,
  });
}

function disposalEvidence(
  inv: Investment,
  input: Partial<DisposalEvidence> = {},
): DisposalEvidence {
  return {
    id: `sale-${(inv.disposals?.length ?? 0) + 1}`,
    investmentId: inv.id,
    quantity: "1",
    disposedOn: "2026-06-10",
    grossAmountMinor: 1000,
    directCharges: [],
    proceeds: { kind: "historical" },
    ...input,
  };
}

function appendDisposal(
  inv: Investment,
  input: Partial<DisposalEvidence> = {},
): InvestmentDisposal {
  const result = previewInvestmentDisposal(inv, disposalEvidence(inv, input));
  if (!result.ok) throw Error(result.error.message);
  inv.disposals = [...(inv.disposals ?? []), result.value];
  return result.value;
}

describe("investmentInclusiveNetWorth — MD11", () => {
  describe("no investments", () => {
    it("leaves account-based net worth unchanged", () => {
      const accounts = accountsWith(
        { type: "bank", balanceMinor: 100_000 },
        { type: "creditCard", balanceMinor: 30_000 },
      );
      const result = investmentInclusiveNetWorth(accounts, [], today);
      expect(summarize(result)).toEqual({
        accountBased: 70_000,
        reliable: 0,
        overlap: 0,
        inclusive: 70_000,
        uncertain: 0,
        incomplete: false,
        conflicting: false,
      });
      expect(result.investmentInclusiveMinor).toBe(result.accountBasedMinor);
    });

    it("matches netWorthBreakdown exactly when there are no investments", () => {
      const accounts = accountsWith(
        { type: "bank", balanceMinor: 50_000 },
        { type: "cash", balanceMinor: 10_000 },
        { type: "wallet", balanceMinor: 5_000 },
        { type: "creditCard", balanceMinor: 20_000 },
      );
      const result = investmentInclusiveNetWorth(accounts, [], today);
      expect(result.accountBased).toEqual(netWorthBreakdown(accounts));
      expect(result.investmentInclusiveMinor).toBe(netWorthBreakdown(accounts).netWorthMinor);
    });
  });

  describe("standalone investment (no linked account)", () => {
    it("adds reliable confirmed market value without double-counting", () => {
      const accounts = accountsWith({ type: "bank", balanceMinor: 100_000 });
      const inv = holdingWith({
        
        valuations: [valuation({ id: "v1", valuationDate: "2026-01-01", marketValueMinor: 150_000 })],
      });
      const result = investmentInclusiveNetWorth(accounts, [inv], today);
      expect(summarize(result)).toEqual({
        accountBased: 100_000,
        reliable: 150_000,
        overlap: 0,
        inclusive: 250_000,
        uncertain: 0,
        incomplete: false,
        conflicting: false,
      });
    });

    it("does not add when there is no reliable valuation", () => {
      const accounts = accountsWith({ type: "bank", balanceMinor: 100_000 });
      const inv = holdingWith({});
      const result = investmentInclusiveNetWorth(accounts, [inv], today);
      expect(result.reliableInvestmentValueMinor).toBe(0);
      expect(result.investmentInclusiveMinor).toBe(100_000);
      expect(result.incompleteValuation).toBe(true);
    });
  });

  describe("linked investment account — overlap uncertainty", () => {
    it("reports linked holding value as uncertain, not added to reliable", () => {
      const accounts = accountsWith({ type: "bank", balanceMinor: 100_000 });
      const inv = holdingWith({
        accountId: "acct-0",
        valuations: [valuation({ id: "v1", valuationDate: "2026-01-01", marketValueMinor: 150_000 })],
      });
      const result = investmentInclusiveNetWorth(accounts, [inv], today);
      expect(summarize(result)).toEqual({
        accountBased: 100_000,
        reliable: 0,
        overlap: 0,
        inclusive: 100_000,
        uncertain: 150_000,
        incomplete: false,
        conflicting: false,
      });
    });

    it("does not double-count when account balance already includes holding value", () => {
      const accounts = accountsWith({ type: "bank", balanceMinor: 250_000 });
      const inv = holdingWith({
        accountId: "acct-0",
        valuations: [valuation({ id: "v1", valuationDate: "2026-01-01", marketValueMinor: 150_000 })],
      });
      const result = investmentInclusiveNetWorth(accounts, [inv], today);
      expect(result.investmentInclusiveMinor).toBe(250_000);
      expect(result.uncertainInvestmentValueMinor).toBe(150_000);
    });

    it("does not create artificial gain from cash moved into investment", () => {
      const accounts = accountsWith({ type: "bank", balanceMinor: 0 });
      const inv = holdingWith({
        accountId: "acct-0",
        valuations: [valuation({ id: "v1", valuationDate: "2026-01-01", marketValueMinor: 100_000 })],
      });
      const result = investmentInclusiveNetWorth(accounts, [inv], today);
      expect(result.investmentInclusiveMinor).toBe(0);
      expect(result.uncertainInvestmentValueMinor).toBe(100_000);
    });
  });

  describe("multiple holdings in one account", () => {
    it("treats each linked holding's value as uncertain separately", () => {
      const accounts = accountsWith({ type: "bank", balanceMinor: 100_000 });
      const inv1 = holdingWith({
        id: "inv-1",
        accountId: "acct-0",
        valuations: [valuation({ id: "v1", valuationDate: "2026-01-01", marketValueMinor: 60_000 })],
      });
      const inv2 = holdingWith({
        id: "inv-2",
        accountId: "acct-0",
        valuations: [valuation({ id: "v2", valuationDate: "2026-02-01", marketValueMinor: 40_000 })],
      });
      const result = investmentInclusiveNetWorth(accounts, [inv1, inv2], today);
      expect(result.reliableInvestmentValueMinor).toBe(0);
      expect(result.uncertainInvestmentValueMinor).toBe(100_000);
      expect(result.investmentInclusiveMinor).toBe(100_000);
    });

    it("adds reliable values for standalone holdings alongside linked ones", () => {
      const accounts = accountsWith({ type: "bank", balanceMinor: 100_000 });
      const linked = holdingWith({
        id: "inv-linked",
        accountId: "acct-0",
        valuations: [valuation({ id: "v1", valuationDate: "2026-01-01", marketValueMinor: 50_000 })],
      });
      const standalone = holdingWith({
        id: "inv-standalone",
        
        valuations: [valuation({ id: "v2", valuationDate: "2026-02-01", marketValueMinor: 80_000 })],
      });
      const result = investmentInclusiveNetWorth(accounts, [linked, standalone], today);
      expect(result.reliableInvestmentValueMinor).toBe(80_000);
      expect(result.uncertainInvestmentValueMinor).toBe(50_000);
      expect(result.investmentInclusiveMinor).toBe(180_000);
    });
  });

  describe("independently identifiable uninvested cash", () => {
    it("treats cash account as account-based, not investment value", () => {
      const accounts = accountsWith(
        { type: "cash", balanceMinor: 30_000 },
        { type: "wallet", balanceMinor: 20_000 },
      );
      const inv = holdingWith({
        
        valuations: [valuation({ id: "v1", valuationDate: "2026-01-01", marketValueMinor: 50_000 })],
      });
      const result = investmentInclusiveNetWorth(accounts, [inv], today);
      expect(result.accountBasedMinor).toBe(50_000);
      expect(result.reliableInvestmentValueMinor).toBe(50_000);
      expect(result.investmentInclusiveMinor).toBe(100_000);
    });
  });

  describe("missing or conflicting valuation", () => {
    it("marks incomplete when no valuation and no legacy snapshot", () => {
      const accounts = accountsWith({ type: "bank", balanceMinor: 100_000 });
      const inv = holdingWith({});
      const result = investmentInclusiveNetWorth(accounts, [inv], today);
      expect(result.incompleteValuation).toBe(true);
      expect(result.reliableInvestmentValueMinor).toBe(0);
    });

    it("marks conflicting when unresolved same-date conflict", () => {
      const accounts = accountsWith({ type: "bank", balanceMinor: 100_000 });
      const inv = holdingWith({
        
        valuations: [
          valuation({ id: "v1", valuationDate: "2026-04-01", marketValueMinor: 100_000 }),
          valuation({ id: "v2", valuationDate: "2026-04-01", marketValueMinor: 120_000 }),
        ],
        valuationConflict: {
          valuationDate: "2026-04-01",
          resolved: false,
          conflictingAmounts: [100_000, 120_000],
        },
      });
      const result = investmentInclusiveNetWorth(accounts, [inv], today);
      expect(result.conflictingValuation).toBe(true);
      expect(result.incompleteValuation).toBe(true);
      expect(result.reliableInvestmentValueMinor).toBe(0);
    });

    it("does not mark conflicting when conflict is resolved", () => {
      const accounts = accountsWith({ type: "bank", balanceMinor: 100_000 });
      const inv = holdingWith({
        
        valuations: [
          valuation({ id: "v1", valuationDate: "2026-04-01", marketValueMinor: 100_000 }),
          valuation({ id: "v2", valuationDate: "2026-04-01", marketValueMinor: 120_000 }),
        ],
        valuationConflict: {
          valuationDate: "2026-04-01",
          resolved: true,
          resolvedValuationId: "v2",
          resolvedMarketValueMinor: 120_000,
          conflictingAmounts: [100_000, 120_000],
        },
      });
      const result = investmentInclusiveNetWorth(accounts, [inv], today);
      expect(result.conflictingValuation).toBe(false);
      expect(result.reliableInvestmentValueMinor).toBe(120_000);
    });
  });

  describe("future valuation exclusion", () => {
    it("excludes future-dated confirmed valuations", () => {
      const accounts = accountsWith({ type: "bank", balanceMinor: 100_000 });
      const inv = holdingWith({
        
        valuations: [
          valuation({ id: "v1", valuationDate: "2027-01-01", marketValueMinor: 200_000 }),
        ],
      });
      const result = investmentInclusiveNetWorth(accounts, [inv], today);
      expect(result.reliableInvestmentValueMinor).toBe(0);
      expect(result.investmentInclusiveMinor).toBe(100_000);
    });
  });

  describe("historical valuation precedence", () => {
    it("uses latest confirmed valuation on or before today", () => {
      const accounts = accountsWith({ type: "bank", balanceMinor: 100_000 });
      const inv = holdingWith({
        
        valuations: [
          valuation({ id: "v1", valuationDate: "2026-01-01", marketValueMinor: 100_000 }),
          valuation({ id: "v2", valuationDate: "2026-06-01", marketValueMinor: 150_000 }),
          valuation({ id: "v3", valuationDate: "2026-03-01", marketValueMinor: 120_000 }),
        ],
      });
      const result = investmentInclusiveNetWorth(accounts, [inv], today);
      expect(result.reliableInvestmentValueMinor).toBe(150_000);
      expect(result.investmentInclusiveMinor).toBe(250_000);
    });
  });

  describe("unknown cost with reliable market value", () => {
    it("uses confirmed market value even when cost basis is unknown", () => {
      const accounts = accountsWith({ type: "bank", balanceMinor: 100_000 });
      const inv = holdingWith({
        
        amountMinor: 0,
        priorAmountMinor: 0,
        valuations: [valuation({ id: "v1", valuationDate: "2026-01-01", marketValueMinor: 200_000 })],
      });
      const result = investmentInclusiveNetWorth(accounts, [inv], today);
      expect(result.reliableInvestmentValueMinor).toBe(200_000);
      expect(result.investmentInclusiveMinor).toBe(300_000);
    });
  });

  describe("credit card debt and negative net worth", () => {
    it("keeps card debt subtracted and can show negative inclusive net worth", () => {
      const accounts = accountsWith(
        { type: "bank", balanceMinor: 10_000 },
        { type: "creditCard", balanceMinor: 50_000 },
      );
      const inv = holdingWith({
        
        valuations: [valuation({ id: "v1", valuationDate: "2026-01-01", marketValueMinor: 5_000 })],
      });
      const result = investmentInclusiveNetWorth(accounts, [inv], today);
      expect(result.accountBasedMinor).toBe(-40_000);
      expect(result.investmentInclusiveMinor).toBe(-35_000);
    });
  });

  describe("legacy and recurring investments", () => {
    it("treats legacy snapshot (no confirmed date) as uncertain", () => {
      const accounts = accountsWith({ type: "bank", balanceMinor: 100_000 });
      const inv = holdingWith({
        
        currentValueMinor: 100_000,
      });
      const result = investmentInclusiveNetWorth(accounts, [inv], today);
      expect(result.reliableInvestmentValueMinor).toBe(0);
      expect(result.uncertainInvestmentValueMinor).toBe(100_000);
      expect(result.investmentInclusiveMinor).toBe(100_000);
    });

    it("treats recurring investment with prior amount and contributions", () => {
      const accounts = accountsWith({ type: "bank", balanceMinor: 100_000 });
      const inv = holdingWith({
        
        isRecurring: true,
        priorAmountMinor: 50_000,
        valuations: [valuation({ id: "v1", valuationDate: "2026-01-01", marketValueMinor: 120_000 })],
      });
      const result = investmentInclusiveNetWorth(accounts, [inv], today);
      expect(result.reliableInvestmentValueMinor).toBe(120_000);
      expect(result.investmentInclusiveMinor).toBe(220_000);
    });
  });

  describe("safe-integer boundaries", () => {
    it("handles large but safe integer values", () => {
      const maxSafe = Number.MAX_SAFE_INTEGER;
      const accounts = accountsWith({ type: "bank", balanceMinor: maxSafe - 100_000 });
      const inv = holdingWith({
        valuations: [valuation({ id: "v1", valuationDate: "2026-01-01", marketValueMinor: 100_000 })],
      });
      const result = investmentInclusiveNetWorth(accounts, [inv], today);
      expect(result.investmentInclusiveMinor).toBe(maxSafe);
    });
  });

  describe("disposals and transfers — no double counting", () => {
    it("partial disposal: remaining holding value added, proceeds not double-counted", () => {
      const accounts = accountsWith({ type: "bank", balanceMinor: 100 });
      const inv = holdingWithLots([lot("a", "3", 300)]);
      appendDisposal(inv, { quantity: "1" });
      inv.valuations = [
        makeValuation({
          id: "v1",
          source: undefined,
          valuationDate: "2026-06-11",
          marketValueMinor: 200,
          confirmed: true,
          createdAt: 1_772_000_000_000,
        }),
      ];
      const result = investmentInclusiveNetWorth(accounts, [inv], "2026-06-15");
      expect(result.accountBasedMinor).toBe(100);
      expect(result.reliableInvestmentValueMinor).toBe(200);
      expect(result.investmentInclusiveMinor).toBe(300);
    });

    it("full disposal: no remaining holding value to add", () => {
      const accounts = accountsWith({ type: "bank", balanceMinor: 300 });
      const inv = holdingWithLots([lot("a", "3", 300)]);
      appendDisposal(inv, { quantity: "3" });
      const result = investmentInclusiveNetWorth(accounts, [inv], "2026-06-15");
      expect(result.accountBasedMinor).toBe(300);
      expect(result.reliableInvestmentValueMinor).toBe(0);
      expect(result.investmentInclusiveMinor).toBe(300);
    });

    it("stale valuation after disposal is not used", () => {
      const accounts = accountsWith({ type: "bank", balanceMinor: 100 });
      const inv = holdingWithLots([lot("a", "3", 300)]);
      appendDisposal(inv, { quantity: "1" });
      inv.valuations = [
        makeValuation({
          id: "v1",
          source: undefined,
          valuationDate: "2026-06-09",
          marketValueMinor: 300,
          confirmed: true,
          createdAt: 1_772_000_000_000,
        }),
      ];
      const result = investmentInclusiveNetWorth(accounts, [inv], "2026-06-15");
      expect(result.reliableInvestmentValueMinor).toBe(0);
      expect(result.incompleteValuation).toBe(true);
    });

    it("transfer conservation: moving units between holdings preserves total value", () => {
      const accounts = accountsWith({ type: "bank", balanceMinor: 100_000 });
      const source = holdingWithLots([lot("a", "3", 300)], {
        id: "source",
        accountId: "acct-0",
        isin: "INE123A01016",
        instrumentType: "stock",
      });
      const dest = holdingWithLots([], {
        id: "dest",
        
        isin: "INE123A01016",
        instrumentType: "stock",
        acquisition: { lots: [], quantityComplete: true, costComplete: true },
      });

      const transfer = {
        id: "transfer-1",
        sourceId: source.id,
        destinationId: dest.id,
        transferredOn: "2026-06-05",
        quantity: "1",
        sourceEvidence: "manual",
        sourceDisposalCount: 0,
        destinationDisposalCount: 0,
        allocations: [
          { lotId: "transfer:transfer-1:0", acquiredOn: "2026-06-01", quantity: "1", grossAmountMinor: 100 },
        ],
      } as const;
      source.transfers = [transfer];
      dest.transfers = [transfer];

      const result = investmentInclusiveNetWorth(accounts, [source, dest], "2026-06-15");
      expect(result.investmentInclusiveMinor).toBe(100_000);
    });
  });

  describe("cash dividend vs direct reinvestment", () => {
    it("cash dividend: net amount in account, no holding value change", () => {
      const accounts = accountsWith({ type: "bank", balanceMinor: 100_500 });
      const inv = holdingWith({
        
        valuations: [valuation({ id: "v1", valuationDate: "2026-01-01", marketValueMinor: 100_000 })],
      });
      const result = investmentInclusiveNetWorth(accounts, [inv], today);
      expect(result.accountBasedMinor).toBe(100_500);
      expect(result.reliableInvestmentValueMinor).toBe(100_000);
      expect(result.investmentInclusiveMinor).toBe(200_500);
    });

    it("direct reinvestment: no cash to account, lot added to holding", () => {
      const accounts = accountsWith({ type: "bank", balanceMinor: 100_000 });
      const inv = holdingWithLots([lot("a", "3", 300)], {
        
        valuations: [valuation({ id: "v1", valuationDate: "2026-01-01", marketValueMinor: 400 })],
      });
      const result = investmentInclusiveNetWorth(accounts, [inv], today);
      expect(result.accountBasedMinor).toBe(100_000);
      expect(result.reliableInvestmentValueMinor).toBe(400);
      expect(result.investmentInclusiveMinor).toBe(100_400);
    });
  });

  describe("funded acquisition conservation", () => {
    it("buying an investment conserves net worth when bank was reduced", () => {
      const accounts = accountsWith({ type: "bank", balanceMinor: 0 });
      const inv = holdingWith({
        
        valuations: [valuation({ id: "v1", valuationDate: "2026-01-01", marketValueMinor: 100_000 })],
      });
      const result = investmentInclusiveNetWorth(accounts, [inv], today);
      expect(result.accountBasedMinor).toBe(0);
      expect(result.reliableInvestmentValueMinor).toBe(100_000);
      expect(result.investmentInclusiveMinor).toBe(100_000);
    });

    it("when purchase account is linked, value is uncertain not double-counted", () => {
      const accounts = accountsWith({ type: "bank", balanceMinor: 100_000 });
      const inv = holdingWith({
        accountId: "acct-0",
        valuations: [valuation({ id: "v1", valuationDate: "2026-01-01", marketValueMinor: 100_000 })],
      });
      const result = investmentInclusiveNetWorth(accounts, [inv], today);
      expect(result.accountBasedMinor).toBe(100_000);
      expect(result.reliableInvestmentValueMinor).toBe(0);
      expect(result.uncertainInvestmentValueMinor).toBe(100_000);
      expect(result.investmentInclusiveMinor).toBe(100_000);
    });
  });
});
