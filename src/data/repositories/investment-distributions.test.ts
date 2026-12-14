import { describe, expect, it } from "vitest";

import {
  distributionSourceEvidence,
  normalizeDistributionEvidence,
  recordInvestmentDistribution,
} from "@/data/investment-distributions";
import { investmentsRepository } from "@/data/repositories/investments";
import { transactionsRepository } from "@/data/repositories/transactions";
import { runUnitOfWork } from "@/data/repositories/unit-of-work";
import { createRepoContext } from "@/data/repositories/run";
import type { DistributionProceeds, InvestmentDistribution } from "@/domain/models/entities";
import { distributionSummary, validateDistributionEvidence } from "@/domain/services/investment-distributions";
import { investedValueMinor, investmentMarketValue, investmentReturns } from "@/domain/services/investment";
import { makeValuation } from "@/domain/services/investment-valuation";
import { newId } from "@/lib/ids";
import { createTestDatabase } from "../testing/harness";

const now = () => 1_700_000_000_000;

function distributionInput(overrides: Partial<{
  kind: InvestmentDistribution["kind"];
  grossAmountMinor: number;
  withheldAmountMinor: number;
  netAmountMinor: number;
  proceeds: DistributionProceeds;
  reinvestment: NonNullable<InvestmentDistribution["reinvestment"]>;
}> = {}): InvestmentDistribution {
  const id = newId();
  const base: InvestmentDistribution = {
    id,
    investmentId: newId(),
    occurredOn: "2024-01-15",
    kind: "cashDividend",
    grossAmountMinor: 100000,
    netAmountMinor: 100000,
    proceeds: { kind: "historical" },
  };
  return { ...base, ...overrides };
}

describe("M6 distribution evidence normalization", () => {
  it("accepts gross/net/withheld reconciliation", () => {
    const result = normalizeDistributionEvidence(distributionInput({
      grossAmountMinor: 100000,
      withheldAmountMinor: 10000,
      netAmountMinor: 90000,
    }));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.withheldAmountMinor).toBe(10000);
      expect(result.value.netAmountMinor).toBe(90000);
    }
  });

  it("rejects net that does not equal gross minus withholding", () => {
    const result = normalizeDistributionEvidence(distributionInput({
      grossAmountMinor: 100000,
      withheldAmountMinor: 10000,
      netAmountMinor: 95000,
    }));
    expect(result.ok).toBe(false);
  });

  it("rejects fee with withholding", () => {
    const result = normalizeDistributionEvidence(distributionInput({
      kind: "fee",
      grossAmountMinor: 5000,
      netAmountMinor: 5000,
      withheldAmountMinor: 1000,
    }));
    expect(result.ok).toBe(false);
  });

  it("rejects reinvestment on non-dividend", () => {
    const result = normalizeDistributionEvidence(distributionInput({
      kind: "tax",
      grossAmountMinor: 5000,
      netAmountMinor: 5000,
      reinvestment: {
        lotId: newId(),
        acquiredOn: "2024-01-15",
        quantity: "1",
        unitPriceDecimal: "5000",
        costMinor: 5000,
      },
    }));
    expect(result.ok).toBe(false);
  });

  it("source evidence preserves gross/net/withheld", () => {
    const d = distributionInput({
      grossAmountMinor: 100000,
      withheldAmountMinor: 10000,
      netAmountMinor: 90000,
    });
    const source = distributionSourceEvidence(d);
    expect(source.grossAmountMinor).toBe(100000);
    expect(source.withheldAmountMinor).toBe(10000);
    expect(source.netAmountMinor).toBe(90000);
  });
});

describe("M6 distribution recording (IndexedDB)", () => {
  async function setup() {
    const test = await createTestDatabase();
    const ctx = createRepoContext(test.db, { now });
    const invRepo = investmentsRepository(ctx);
    const txRepo = transactionsRepository(ctx);

    const inv = await invRepo.create({
      instrumentType: "mutualFund",
      name: "Test Fund",
      amountMinor: 0,
      date: "2024-01-01",
      note: "",
      accountId: "acc-1",
      isRecurring: false,
      isActive: true,
      isPaused: false,
      autopayEnabled: false,
      priorAmountMinor: 0,
    });
    await test.db.accounts.put({
      id: "acc-1",
      type: "bank",
      name: "Bank",
      balanceMinor: 1000000,
      createdAt: now(),
      updatedAt: now(),
      deviceId: "test",
    });

    return { ctx, db: test.db, inv, invRepo, txRepo, destroy: () => test.destroy() };
  }

  it("records a funded cash dividend as income and increases account by net", async () => {
    const { ctx, db, inv, txRepo, destroy } = await setup();
    try {
      const distId = newId();
      const txId = newId();
      const result = await recordInvestmentDistribution(ctx, {
        id: distId,
        investmentId: inv.id,
        occurredOn: "2024-01-15",
        kind: "cashDividend",
        grossAmountMinor: 100000,
        withheldAmountMinor: 10000,
        netAmountMinor: 90000,
        proceeds: { kind: "funded", accountId: "acc-1", transactionId: txId },
      });

      if (!result.ok) console.error("DIST ERROR:", JSON.stringify(result.error));
      expect(result.ok).toBe(true);
      if (result.ok) {
        const account = await db.accounts.get("acc-1");
        expect(account!.balanceMinor).toBe(1_090_000);
        const tx = await txRepo.get(txId);
        expect(tx!.type).toBe("income");
        expect(tx!.amountMinor).toBe(90000);
      }
    } finally {
      await destroy();
    }
  });

  it("records a historical dividend without a ledger effect", async () => {
    const { ctx, inv, destroy } = await setup();
    try {
      const result = await recordInvestmentDistribution(ctx, {
        id: newId(),
        investmentId: inv.id,
        occurredOn: "2024-01-15",
        kind: "cashDividend",
        grossAmountMinor: 100000,
        netAmountMinor: 100000,
        proceeds: { kind: "historical" },
      });

      if (!result.ok) console.error("DIST ERROR:", JSON.stringify(result.error));
      expect(result.ok).toBe(true);
      const saved = await investmentsRepository(ctx).get(inv.id);
      expect(saved!.distributions?.length).toBe(1);
    } finally {
      await destroy();
    }
  });

  it("rejects duplicate distribution ID on replay", async () => {
    const { ctx, db, inv, txRepo, destroy } = await setup();
    try {
      const distId = newId();
      const txId = newId();
      await recordInvestmentDistribution(ctx, {
        id: distId,
        investmentId: inv.id,
        occurredOn: "2024-01-15",
        kind: "cashDividend",
        grossAmountMinor: 100000,
        netAmountMinor: 100000,
        proceeds: { kind: "funded", accountId: "acc-1", transactionId: txId },
      });

      const result = await recordInvestmentDistribution(ctx, {
        id: distId,
        investmentId: inv.id,
        occurredOn: "2024-01-15",
        kind: "cashDividend",
        grossAmountMinor: 100000,
        netAmountMinor: 100000,
        proceeds: { kind: "funded", accountId: "acc-1", transactionId: newId() },
      });

      expect(result.ok).toBe(false);
    } finally {
      await destroy();
    }
  });

  it("records a standalone fee as expense debiting account", async () => {
    const { ctx, db, inv, txRepo, destroy } = await setup();
    try {
      const txId = newId();
      const result = await recordInvestmentDistribution(ctx, {
        id: newId(),
        investmentId: inv.id,
        occurredOn: "2024-01-15",
        kind: "fee",
        grossAmountMinor: 5000,
        netAmountMinor: 5000,
        proceeds: { kind: "funded", accountId: "acc-1", transactionId: txId },
      });

      if (!result.ok) console.error("DIST ERROR:", JSON.stringify(result.error));
      expect(result.ok).toBe(true);
      if (result.ok) {
        const account = await db.accounts.get("acc-1");
        expect(account!.balanceMinor).toBe(995_000);
        const tx = await txRepo.get(txId);
        expect(tx!.type).toBe("expense");
        expect(tx!.amountMinor).toBe(5000);
      }
    } finally {
      await destroy();
    }
  });

  it("records an actual tax as taxAndFee expense debiting account", async () => {
    const { ctx, db, inv, txRepo, destroy } = await setup();
    try {
      const txId = newId();
      const result = await recordInvestmentDistribution(ctx, {
        id: newId(),
        investmentId: inv.id,
        occurredOn: "2024-01-15",
        kind: "tax",
        grossAmountMinor: 3000,
        netAmountMinor: 3000,
        proceeds: { kind: "funded", accountId: "acc-1", transactionId: txId },
      });

      if (!result.ok) console.error("DIST ERROR:", JSON.stringify(result.error));
      expect(result.ok).toBe(true);
      if (result.ok) {
        const account = await db.accounts.get("acc-1");
        expect(account!.balanceMinor).toBe(997_000);
        const tx = await txRepo.get(txId);
        expect(tx!.type).toBe("expense");
        expect(tx!.amountMinor).toBe(3000);
      }
    } finally {
      await destroy();
    }
  });

  it("preserves distribution evidence through save and reload", async () => {
    const { ctx, inv, destroy } = await setup();
    try {
      await recordInvestmentDistribution(ctx, {
        id: newId(),
        investmentId: inv.id,
        occurredOn: "2024-01-15",
        kind: "cashDividend",
        grossAmountMinor: 100000,
        withheldAmountMinor: 10000,
        netAmountMinor: 90000,
        proceeds: { kind: "historical" },
      });

      const saved = await investmentsRepository(ctx).get(inv.id);
      expect(saved).not.toBeNull();
      if (!saved) return;
      expect(saved.distributions?.length).toBe(1);
      expect(saved.distributions![0]!.grossAmountMinor).toBe(100000);
      expect(saved.distributions![0]!.withheldAmountMinor).toBe(10000);
      expect(saved.distributions![0]!.netAmountMinor).toBe(90000);
    } finally {
      await destroy();
    }
  });

  describe("M6 distribution atomic rollback", () => {
    async function setup() {
      const test = await createTestDatabase();
      const ctx = createRepoContext(test.db, { now });
      const invRepo = investmentsRepository(ctx);
      const txRepo = transactionsRepository(ctx);

      const inv = await invRepo.create({
        instrumentType: "mutualFund",
        name: "Test Fund",
        amountMinor: 0,
        date: "2024-01-01",
        note: "",
        accountId: "acc-1",
        isRecurring: false,
        isActive: true,
        isPaused: false,
        autopayEnabled: false,
        priorAmountMinor: 0,
      });
      await test.db.accounts.put({
        id: "acc-1",
        type: "bank",
        name: "Bank",
        balanceMinor: 1000000,
        createdAt: now(),
        updatedAt: now(),
        deviceId: "test",
      });

      return { ctx, db: test.db, inv, invRepo, txRepo, destroy: () => test.destroy() };
    }

    it("rolls back evidence + ledger + balance when a throw lands after the ledger write", async () => {
      const { ctx, db, inv, invRepo, txRepo, destroy } = await setup();
      try {
        const distId = newId();
        const txId = newId();
        await expect(
          runUnitOfWork(ctx, async (uow) => {
            // 1. Append distribution evidence (a write).
            await uow.investments.appendDistribution({
              id: distId,
              investmentId: inv.id,
              occurredOn: "2024-01-15",
              kind: "cashDividend",
              grossAmountMinor: 100000,
              withheldAmountMinor: 10000,
              netAmountMinor: 90000,
              proceeds: { kind: "funded", accountId: "acc-1", transactionId: txId },
            });
            // 2. Post the ledger proceeds (a second write that adjusts the balance).
            await uow.transactions.applyDistributionProceeds(
              {
                id: distId,
                investmentId: inv.id,
                occurredOn: "2024-01-15",
                kind: "cashDividend",
                grossAmountMinor: 100000,
                withheldAmountMinor: 10000,
                netAmountMinor: 90000,
                proceeds: { kind: "funded", accountId: "acc-1", transactionId: txId },
              },
              "Dividend credit",
            );
            // 3. Forced intermediate failure after evidence + ledger writes.
            throw new Error("forced-intermediate-failure");
          }),
        ).rejects.toThrow("forced-intermediate-failure");

        // Nothing survived: no evidence, no ledger row, no balance movement.
        const saved = await invRepo.get(inv.id);
        expect(saved?.distributions ?? []).toHaveLength(0);
        expect(await txRepo.get(txId)).toBeNull();
        const account = await db.accounts.get("acc-1");
        expect(account!.balanceMinor).toBe(1_000_000);
      } finally {
        await destroy();
      }
    });
  });
});

describe("M6 reinvestment creates a transferable acquisition lot", () => {
  function unwrap<T>(result: { ok: true; value: T } | { ok: false; error: { message: string } }): T {
    if (!result.ok) throw new Error(result.error.message);
    return result.value;
  }

  const reinvestmentEvidence = {
    lotId: "lot-reinvest-1",
    acquiredOn: "2024-01-15",
    quantity: "1",
    unitPriceDecimal: "500", // ₹500/unit; units x price = ₹500 = dividend net
    costMinor: 50_000, // ₹500
  };

  async function setup() {
    const test = await createTestDatabase();
    const ctx = createRepoContext(test.db, { now });
    const invRepo = investmentsRepository(ctx);
    const txRepo = transactionsRepository(ctx);

    await test.db.accounts.put({
      id: "acc-1",
      type: "bank",
      name: "Bank",
      balanceMinor: 1_000_000,
      createdAt: now(),
      updatedAt: now(),
      deviceId: "test",
    });

    const inv = await invRepo.create({
      instrumentType: "mutualFund",
      name: "Test Fund",
      amountMinor: 1_000_000, // ₹10,000 external contribution
      date: "2024-01-01",
      note: "",
      accountId: "acc-1",
      isRecurring: false,
      isActive: true,
      isPaused: false,
      autopayEnabled: false,
      priorAmountMinor: 0,
    });

    return { ctx, db: test.db, inv, invRepo, txRepo, destroy: () => test.destroy() };
  }

  it("records dividend reinvestment and creates the acquisition lot with confirmed basis", async () => {
    const { ctx, db, inv, invRepo, destroy } = await setup();
    try {
      const distId = newId();
      const result = await recordInvestmentDistribution(ctx, {
        id: distId,
        investmentId: inv.id,
        occurredOn: "2024-01-15",
        kind: "cashDividend",
        grossAmountMinor: 50_000, // ₹500
        netAmountMinor: 50_000, // ₹500
        proceeds: { kind: "historical" }, // no bank movement
        reinvestment: reinvestmentEvidence,
      });
      expect(result.ok).toBe(true);
      const distribution = unwrap(result);
      expect(distribution.reinvestment?.costMinor).toBe(50_000);
      expect(distribution.reinvestment?.lotId).toBe("lot-reinvest-1");

      const saved = await invRepo.get(inv.id);
      expect(saved).not.toBeNull();
      if (!saved) return;

      // The acquisition lot exists and is bound to the originating distribution.
      const lot = saved.acquisition?.lots.find((l) => l.reinvestmentFrom === distId);
      expect(lot).toBeDefined();
      expect(lot!.id).toBe("lot-reinvest-1");
      expect(lot!.acquiredOn).toBe("2024-01-15");
      expect(lot!.quantity).toBe("1");
      expect(lot!.unitPriceDecimal).toBe("500");
      expect(lot!.purchase?.kind).toBe("historical");
      expect(lot!.directCharges).toEqual({ complete: true, items: [] });

      // Acquisition basis = ₹10,500 (₹10,000 external contribution + ₹500 reinvested).
      expect(investedValueMinor(saved, [])).toBe(1_050_000);
      // External contribution is unchanged; no new external contribution.
      expect(saved.amountMinor).toBe(1_000_000);
      // Distribution return is ₹500.
      expect(distributionSummary(saved)!.dividendsMinor).toBe(50_000);
      // No bank debit or credit: no transaction posted, balance untouched.
      expect(await db.transactions.count()).toBe(0);
      const account = await db.accounts.get("acc-1");
      expect(account!.balanceMinor).toBe(1_000_000);

      // Market value ₹12,000 → unrealized gain ₹1,500; economic gain vs external
      // contribution ₹2,000 (the ₹500 reinvestment is basis, not new money).
      const valued = {
        ...saved,
        valuations: [makeValuation({ id: "v-1", source: undefined, valuationDate: "2024-01-16", marketValueMinor: 1_200_000, confirmed: true })],
      };
      expect(investmentMarketValue(valued, "2024-01-16")).toBe(1_200_000);
      const returns = investmentReturns(valued, [], "2024-01-16");
      expect(returns).not.toBeNull();
      if (returns) {
        expect(returns.investedMinor).toBe(1_050_000);
        expect(returns.absoluteReturnMinor).toBe(150_000);
      }
    } finally {
      await destroy();
    }
  });

  it("replaying the same reinvestment id creates no duplicate distribution or lot", async () => {
    const { ctx, inv, invRepo, destroy } = await setup();
    try {
      const distId = newId();
      const input: Parameters<typeof recordInvestmentDistribution>[1] = {
        id: distId,
        investmentId: inv.id,
        occurredOn: "2024-01-15",
        kind: "cashDividend",
        grossAmountMinor: 50_000,
        netAmountMinor: 50_000,
        proceeds: { kind: "historical" },
        reinvestment: reinvestmentEvidence,
      };
      expect((await recordInvestmentDistribution(ctx, input)).ok).toBe(true);
      const replay = await recordInvestmentDistribution(ctx, input);
      expect(replay.ok).toBe(true);
      if (replay.ok) expect(replay.value.id).toBe(distId); // idempotent, same record

      const saved = await invRepo.get(inv.id);
      expect(saved!.distributions?.length).toBe(1);
      const lots = saved!.acquisition?.lots ?? [];
      expect(lots.filter((l) => l.reinvestmentFrom === distId)).toHaveLength(1);
      // Basis is preserved exactly once, not doubled on replay.
      expect(investedValueMinor(saved!, [])).toBe(1_050_000);
    } finally {
      await destroy();
    }
  });

  it("rejects reuse of a distribution id with conflicting evidence", async () => {
    const { ctx, inv, destroy } = await setup();
    try {
      const distId = newId();
      const base: Parameters<typeof recordInvestmentDistribution>[1] = {
        id: distId,
        investmentId: inv.id,
        occurredOn: "2024-01-15",
        kind: "cashDividend",
        grossAmountMinor: 50_000,
        netAmountMinor: 50_000,
        proceeds: { kind: "historical" },
        reinvestment: reinvestmentEvidence,
      };
      expect((await recordInvestmentDistribution(ctx, base)).ok).toBe(true);
      const conflicting = await recordInvestmentDistribution(ctx, { ...base, netAmountMinor: 60_000 });
      expect(conflicting.ok).toBe(false);
    } finally {
      await destroy();
    }
  });

  it("rolls back distribution and lot on an intermediate failure through the actual command", async () => {
    const { ctx, inv, invRepo, destroy } = await setup();
    try {
      const distId = newId();
      // Funded proceeds to an unknown account: the lot is created, then the
      // ledger write fails, rolling back both distribution and lot.
      await expect(
        recordInvestmentDistribution(ctx, {
          id: distId,
          investmentId: inv.id,
          occurredOn: "2024-01-15",
          kind: "cashDividend",
          grossAmountMinor: 50_000,
          netAmountMinor: 50_000,
          proceeds: { kind: "funded", accountId: "acc-missing", transactionId: newId() },
          reinvestment: reinvestmentEvidence,
        }),
      ).resolves.toMatchObject({ ok: false });

      const saved = await invRepo.get(inv.id);
      expect(saved?.distributions ?? []).toHaveLength(0);
      expect(saved?.acquisition?.lots ?? []).toHaveLength(0);
      expect(investedValueMinor(saved!, [])).toBe(1_000_000); // only external contribution
    } finally {
      await destroy();
    }
  });

  it("rejects reinvestment when the lot cost does not equal the dividend net", async () => {
    const { ctx, inv, invRepo, destroy } = await setup();
    try {
      const distId = newId();
      const result = await recordInvestmentDistribution(ctx, {
        id: distId,
        investmentId: inv.id,
        occurredOn: "2024-01-15",
        kind: "cashDividend",
        grossAmountMinor: 50_000,
        netAmountMinor: 50_000, // dividend net ₹500
        proceeds: { kind: "historical" },
        reinvestment: { ...reinvestmentEvidence, costMinor: 60_000 }, // lot cost ₹600 ≠ net
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.message).toContain("Reinvestment cost must equal the dividend net receipt.");

      // No distribution or lot is persisted on rejection.
      const saved = await invRepo.get(inv.id);
      expect(saved?.distributions ?? []).toHaveLength(0);
      expect(saved?.acquisition?.lots ?? []).toHaveLength(0);
      expect(investedValueMinor(saved!, [])).toBe(1_000_000);
    } finally {
      await destroy();
    }
  });

  it("rejects reinvestment with a non-positive or unsafe lot cost", async () => {
    const { ctx, inv, invRepo, destroy } = await setup();
    try {
      const distId = newId();
      const result = await recordInvestmentDistribution(ctx, {
        id: distId,
        investmentId: inv.id,
        occurredOn: "2024-01-15",
        kind: "cashDividend",
        grossAmountMinor: 50_000,
        netAmountMinor: 50_000,
        proceeds: { kind: "historical" },
        reinvestment: { ...reinvestmentEvidence, costMinor: 0 }, // non-positive
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.message).toContain("Reinvestment cost must be positive.");

      const saved = await invRepo.get(inv.id);
      expect(saved?.distributions ?? []).toHaveLength(0);
      expect(saved?.acquisition?.lots ?? []).toHaveLength(0);
      expect(investedValueMinor(saved!, [])).toBe(1_000_000);
    } finally {
      await destroy();
    }
  });
});
