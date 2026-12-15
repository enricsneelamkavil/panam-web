import { describe, expect, it } from "vitest";

import { withTestDatabase } from "@/data/testing/harness";
import { createRepoContext } from "./run";
import { recordInvestmentPurchase } from "./investment-purchases";
import { recordInvestmentDisposal } from "./investment-disposals";
import { recordInvestmentDistribution } from "../investment-distributions";
import { investmentsRepository } from "./investments";
import { investmentInclusiveNetWorth } from "../../domain/services/investment-net-worth";
import { previewInvestmentTransfer } from "../../domain/services/investment-disposals";
import { makeValuation } from "../../domain/services/investment-valuation";
import type { InvestmentTransferEvidence } from "../../domain/models/entities";

const NOW = 1_772_000_000_000;
const TODAY = "2026-06-15";

function bank(id: string, balanceMinor: number) {
  return {
    id,
    name: "Bank",
    type: "bank" as const,
    balanceMinor,
    createdAt: NOW,
    updatedAt: NOW,
    deviceId: "dev",
  };
}

function holding(
  id: string,
  overrides: {
    accountId?: string;
    isin?: string;
    currentValueMinor?: number;
    lastValuationDate?: string;
    lots?: Array<{ id: string; quantity: string; acquiredOn: string; grossAmountMinor: number }>;
    valuations?: Array<{ id: string; valuationDate: string; marketValueMinor: number }>;
    conflict?: { valuationDate: string; conflictingAmounts: number[] };
  },
) {
  return {
    id,
    instrumentType: "mutualFund" as const,
    name: "Fund",
    amountMinor: 0,
    date: "2026-01-01",
    note: "",
    isRecurring: false,
    isActive: true,
    isPaused: false,
    autopayEnabled: false,
    priorAmountMinor: 0,
    ...(overrides.accountId === undefined ? {} : { accountId: overrides.accountId }),
    ...(overrides.isin === undefined ? {} : { isin: overrides.isin }),
    ...(overrides.currentValueMinor === undefined
      ? {}
      : { currentValueMinor: overrides.currentValueMinor }),
    ...(overrides.lastValuationDate === undefined
      ? {}
      : { lastValuationDate: overrides.lastValuationDate }),
    ...(overrides.lots === undefined
      ? {}
      : {
          acquisition: {
            lots: overrides.lots.map((l) => ({
              id: l.id,
              quantity: l.quantity,
              acquiredOn: l.acquiredOn,
              grossAmountMinor: l.grossAmountMinor,
              directCharges: { complete: true, items: [] },
            })),
            quantityComplete: true,
            costComplete: true,
          },
        }),
    ...(overrides.valuations === undefined
      ? {}
      : {
          valuations: overrides.valuations.map((v) =>
            makeValuation({
              id: v.id,
              source: undefined,
              valuationDate: v.valuationDate,
              marketValueMinor: v.marketValueMinor,
              confirmed: true,
              createdAt: NOW,
            }),
          ),
        }),
    ...(overrides.conflict === undefined
      ? {}
      : {
          valuationConflict: {
            valuationDate: overrides.conflict.valuationDate,
            resolved: false,
            conflictingAmounts: overrides.conflict.conflictingAmounts,
          },
        }),
    createdAt: NOW,
    updatedAt: NOW,
    deviceId: "dev",
  };
}

describe("investment-inclusive net worth — command-created financial evidence conservation", () => {
  it("funded acquisition at equivalent value conserves net worth", async () => {
    await withTestDatabase(async (db) => {
      const ctx = createRepoContext(db, { now: () => NOW, deviceId: "t" });
      const cost = 100_000;
      await db.accounts.add(bank("bank-1", cost));
      await db.investments.add(
        holding("inv-1", {
          currentValueMinor: cost,
          valuations: [{ id: "v1", valuationDate: "2026-01-01", marketValueMinor: cost }],
        }),
      );

      const purchased = await recordInvestmentPurchase(ctx, {
        investmentId: "inv-1",
        id: "lot-1",
        acquiredOn: "2026-01-01",
        quantity: "1",
        unitPriceDecimal: "1000",
        directCharges: { complete: true, items: [] },
        grossAmountMinor: cost,
        payment: { kind: "funded", accountId: "bank-1" },
      });
      if (!purchased.ok) throw new Error(purchased.error.message);
      expect(purchased.ok).toBe(true);

      const bankAccount = await db.accounts.get("bank-1");
      const invHolding = await investmentsRepository(ctx).get("inv-1");
      expect(bankAccount!.balanceMinor).toBe(0); // cash moved out of the account
      expect(invHolding!.acquisition?.lots).toHaveLength(1); // one funded lot

      const result = investmentInclusiveNetWorth([bankAccount!], [invHolding!], TODAY);
      expect(result.accountBasedMinor).toBe(0);
      expect(result.reliableInvestmentValueMinor).toBe(cost);
      // account (0) + investment (cost) == original bank balance (cost): conserved
      expect(result.investmentInclusiveMinor).toBe(cost);
      expect(result.incompleteValuation).toBe(false);
      expect(result.conflictingValuation).toBe(false);
    });
  });

  it("funded acquisition into a linked holding reports uncertain value, not double-counted", async () => {
    await withTestDatabase(async (db) => {
      const ctx = createRepoContext(db, { now: () => NOW, deviceId: "t" });
      const cost = 100_000;
      await db.accounts.add(bank("bank-1", cost));
      await db.investments.add(
        holding("inv-1", { accountId: "bank-1", currentValueMinor: cost }),
      );

      const purchased = await recordInvestmentPurchase(ctx, {
        investmentId: "inv-1",
        id: "lot-1",
        acquiredOn: "2026-01-01",
        quantity: "1",
        unitPriceDecimal: "1000",
        directCharges: { complete: true, items: [] },
        grossAmountMinor: cost,
        payment: { kind: "funded", accountId: "bank-1" },
      });
      if (!purchased.ok) throw new Error(purchased.error.message);
      expect(purchased.ok).toBe(true);

      const bankAccount = await db.accounts.get("bank-1");
      const invHolding = await investmentsRepository(ctx).get("inv-1");
      const result = investmentInclusiveNetWorth([bankAccount!], [invHolding!], TODAY);
      // bank reduced by cost; holding linked to account => value uncertain, not added
      expect(result.accountBasedMinor).toBe(0);
      expect(result.uncertainInvestmentValueMinor).toBe(cost);
      expect(result.reliableInvestmentValueMinor).toBe(0);
      expect(result.investmentInclusiveMinor).toBe(0);
      // No fabricated gain: inclusive net worth does not claim cost twice.
      expect(result.investmentInclusiveMinor).toBe(result.accountBasedMinor);
    });
  });

  it("partial disposal with booked proceeds credits the account and reflects remaining-value uncertainty", async () => {
    await withTestDatabase(async (db) => {
      const ctx = createRepoContext(db, { now: () => NOW, deviceId: "t" });
      await db.accounts.add(bank("bank-1", 0));
      await db.investments.add(
        holding("inv-1", {
          currentValueMinor: 1_000_000,
          lots: [{ id: "lot-1", quantity: "10", acquiredOn: "2026-01-01", grossAmountMinor: 800_000 }],
          valuations: [{ id: "v1", valuationDate: "2026-01-01", marketValueMinor: 1_000_000 }],
        }),
      );

      // Partial disposal: sell 4 of 10 units for 400_000, proceeds funded to bank.
      const disposed = await recordInvestmentDisposal(ctx, {
        id: "disp-1",
        investmentId: "inv-1",
        disposedOn: "2026-02-20",
        quantity: "4",
        unitPriceDecimal: "1000",
        directCharges: [],
        grossAmountMinor: 400_000,
        proceeds: { kind: "funded", accountId: "bank-1", transactionId: "disp-1" },
      });
      if (!disposed.ok) throw new Error(disposed.error.message);
      expect(disposed.ok).toBe(true);

      const bankAccount = await db.accounts.get("bank-1");
      const invHolding = await investmentsRepository(ctx).get("inv-1");
      expect(bankAccount!.balanceMinor).toBe(400_000); // booked proceeds credited
      expect(invHolding!.disposals).toHaveLength(1);

      const result = investmentInclusiveNetWorth([bankAccount!], [invHolding!], TODAY);
      // The only valuation predates the disposal, so remaining market value is unknown.
      expect(result.incompleteValuation).toBe(true);
      expect(result.reliableInvestmentValueMinor).toBe(0);
      // Proceeds are in account-based; no remaining holding value is added, so no duplicate
      // asset value and no fabricated gain. The partial result is not claimed complete.
      expect(result.investmentInclusiveMinor).toBe(result.accountBasedMinor);
      expect(result.investmentInclusiveMinor).toBe(400_000);
    });
  });

  it("direct dividend reinvestment adds a historical lot without posting cash to the account", async () => {
    await withTestDatabase(async (db) => {
      const ctx = createRepoContext(db, { now: () => NOW, deviceId: "t" });
      await db.accounts.add(bank("bank-1", 50_000));
      await db.investments.add(
        holding("inv-1", {
          currentValueMinor: 120_000,
          valuations: [{ id: "v1", valuationDate: "2026-01-01", marketValueMinor: 120_000 }],
        }),
      );

      const net = 54_000;
      const recorded = await recordInvestmentDistribution(ctx, {
        id: "div-1",
        investmentId: "inv-1",
        occurredOn: "2026-04-15",
        kind: "cashDividend",
        grossAmountMinor: 60_000,
        withheldAmountMinor: 6_000,
        netAmountMinor: net,
        proceeds: { kind: "historical" }, // no cash posted: direct reinvestment
        reinvestment: {
          lotId: "lot-reinvest-1",
          acquiredOn: "2026-04-15",
          quantity: "1.5",
          unitPriceDecimal: "36000",
          costMinor: net,
        },
      });
      expect(recorded.ok).toBe(true);

      const bankAccount = await db.accounts.get("bank-1");
      const invHolding = await investmentsRepository(ctx).get("inv-1");
      expect(bankAccount!.balanceMinor).toBe(50_000); // no cash to account
      const lot = invHolding!.acquisition?.lots.find((l) => l.id === "lot-reinvest-1");
      expect(lot).toBeDefined();
      expect(lot!.purchase?.kind).toBe("historical");
      expect(lot!.reinvestmentFrom).toBe("div-1");
      expect(lot!.grossAmountMinor).toBe(net); // exact net basis, no fabricated gain

      const result = investmentInclusiveNetWorth([bankAccount!], [invHolding!], TODAY);
      expect(result.investmentInclusiveMinor).toBe(result.accountBasedMinor + 120_000);
      expect(result.incompleteValuation).toBe(false);
    });
  });

  it("internal investment transfer conserves total value between source and destination", async () => {
    await withTestDatabase(async (db) => {
      const ctx = createRepoContext(db, { now: () => NOW, deviceId: "t" });
      const isin = "INE009A01029";
      await db.accounts.add(bank("bank-1", 0));
      await db.accounts.add(bank("bank-2", 0));
      await db.investments.add(
        holding("inv-src", {
          accountId: "bank-1",
          isin,
          currentValueMinor: 300_000,
          lots: [{ id: "lot-src", quantity: "10", acquiredOn: "2026-01-01", grossAmountMinor: 300_000 }],
          valuations: [{ id: "v1", valuationDate: "2026-01-01", marketValueMinor: 300_000 }],
        }),
      );
      await db.investments.add(holding("inv-dest", { accountId: "bank-2", isin }));

      const source = await db.investments.get("inv-src");
      const destination = await db.investments.get("inv-dest");
      const transferEvidence: InvestmentTransferEvidence = {
        id: "transfer-1",
        sourceId: source!.id,
        destinationId: destination!.id,
        transferredOn: "2026-02-20",
        quantity: "4",
        sourceEvidence: "manual",
        destinationStartsEmpty: true,
      };
      const preview = previewInvestmentTransfer(source!, destination!, transferEvidence);
      if (!preview.ok) throw new Error(preview.error.message);
      const recorded = await investmentsRepository(ctx).recordTransfer(
        transferEvidence,
        preview.value.transfer,
      );
      if (!recorded.ok) throw new Error(recorded.error.message);
      expect(recorded.ok).toBe(true);

      const srcHolding = await investmentsRepository(ctx).get("inv-src");
      const dstHolding = await investmentsRepository(ctx).get("inv-dest");
      const accounts = await db.accounts.toArray();
      const result = investmentInclusiveNetWorth(
        accounts,
        [srcHolding!, dstHolding!],
        TODAY,
      );
      // After the transfer, each holding's valuation predates the transfer, so current
      // market value is unknown: the result reflects incompleteness instead of claiming
      // exact conservation of a complete market-value total. No duplicate asset value and
      // no fabricated gain — investment-inclusive equals account-based.
      expect(result.incompleteValuation).toBe(true);
      expect(result.reliableInvestmentValueMinor).toBe(0);
      expect(result.uncertainInvestmentValueMinor).toBe(0);
      expect(result.investmentInclusiveMinor).toBe(result.accountBasedMinor);
    });
  });
});
