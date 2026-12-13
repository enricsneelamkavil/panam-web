import { describe, expect, it } from "vitest";

import type { Investment } from "@/domain/models/entities";
import { applyConfirmedDematValuation } from "./demat-apply";
import { investmentsRepository } from "./investments";
import { loadFixture, withTestDatabase } from "../testing/harness";
import { createRepoContext } from "./run";
import { importV1Backup } from "../backup/restore";

import { investment } from "../../domain/testing/factories";

const NOW = 1_772_000_000_000; // ≈ 2026-02-25 Asia/Kolkata

async function seedInvestment(
  db: Parameters<typeof createRepoContext>[0],
  overrides: Partial<Investment> = {},
): Promise<string> {
  const ctx = createRepoContext(db, { now: () => NOW, deviceId: "test" });
  const inv = await investmentsRepository(ctx).create({
    ...investment({ id: "inv-1" }),
    ...overrides,
  });
  return inv.id;
}

async function countTransactions(db: Parameters<typeof createRepoContext>[0]): Promise<number> {
  return db.transactions.count();
}

async function countEvents(db: Parameters<typeof createRepoContext>[0]): Promise<number> {
  return db.events.count();
}

describe("applyConfirmedDematValuation — valuation-only, MD08 precedence", () => {
  it("applies a confirmed valuation and derives current snapshot", async () => {
    await withTestDatabase(async (db) => {
      const ctx = createRepoContext(db, { now: () => NOW, deviceId: "test" });
      const id = await seedInvestment(db);

      const updated = await applyConfirmedDematValuation(ctx, {
        investmentId: id,
        currentValueMinor: 150_000,
        valuationDate: "2026-02-01",
        confirmed: true,
        source: "demat-statement",
      });

      expect(updated.currentValueMinor).toBe(150_000);
      expect(updated.lastValuationDate).toBe("2026-02-01");
      expect(updated.upstoxHoldingName).toBeUndefined();
      expect(updated.valuations).toHaveLength(1);
      expect(updated.valuations![0]!.confirmed).toBe(true);
      expect(updated.valuations![0]!.source).toBe("demat-statement");

      const stored = await investmentsRepository(ctx).get(id);
      expect(stored?.currentValueMinor).toBe(150_000);
      expect(stored?.valuations).toHaveLength(1);
    });
  });

  it("newer valuation becomes current; older retained as history", async () => {
    await withTestDatabase(async (db) => {
      const ctx = createRepoContext(db, { now: () => NOW, deviceId: "test" });
      const id = await seedInvestment(db);

      await applyConfirmedDematValuation(ctx, {
        investmentId: id,
        currentValueMinor: 100_000,
        valuationDate: "2026-01-15",
        confirmed: true,
      });
      await applyConfirmedDematValuation(ctx, {
        investmentId: id,
        currentValueMinor: 200_000,
        valuationDate: "2026-02-01",
        confirmed: true,
      });

      const stored = await investmentsRepository(ctx).get(id);
      expect(stored?.currentValueMinor).toBe(200_000);
      expect(stored?.lastValuationDate).toBe("2026-02-01");
      expect(stored?.valuations).toHaveLength(2); // older retained
    });
  });

  it("older valuation import does not replace newer current", async () => {
    await withTestDatabase(async (db) => {
      const ctx = createRepoContext(db, { now: () => NOW, deviceId: "test" });
      const id = await seedInvestment(db);

      await applyConfirmedDematValuation(ctx, {
        investmentId: id,
        currentValueMinor: 200_000,
        valuationDate: "2026-02-01",
        confirmed: true,
      });
      await applyConfirmedDematValuation(ctx, {
        investmentId: id,
        currentValueMinor: 100_000,
        valuationDate: "2026-01-15",
        confirmed: true,
      });

      const stored = await investmentsRepository(ctx).get(id);
      expect(stored?.currentValueMinor).toBe(200_000); // newer kept
      expect(stored?.valuations).toHaveLength(2);
    });
  });

  it("future-dated evidence is not eligible before its date", async () => {
    await withTestDatabase(async (db) => {
      const ctx = createRepoContext(db, { now: () => NOW, deviceId: "test" });
      const id = await seedInvestment(db);

      await applyConfirmedDematValuation(ctx, {
        investmentId: id,
        currentValueMinor: 999_000,
        valuationDate: "2026-04-01", // future relative to NOW
        confirmed: true,
      });

      const stored = await investmentsRepository(ctx).get(id);
      // stored as history but NOT current (no eligible confirmed valuation)
      expect(stored?.currentValueMinor).toBeUndefined();
      expect(stored?.lastValuationDate).toBeUndefined();
      expect(stored?.valuations).toHaveLength(1);
    });
  });

  it("idempotent replay of the same source does not duplicate evidence", async () => {
    await withTestDatabase(async (db) => {
      const ctx = createRepoContext(db, { now: () => NOW, deviceId: "test" });
      const id = await seedInvestment(db);

      await applyConfirmedDematValuation(ctx, {
        investmentId: id,
        currentValueMinor: 100_000,
        valuationDate: "2026-02-01",
        confirmed: true,
        source: "stmt-A",
      });
      await applyConfirmedDematValuation(ctx, {
        investmentId: id,
        currentValueMinor: 100_000,
        valuationDate: "2026-02-01",
        confirmed: true,
        source: "stmt-A", // same identified source → replay
      });

      const stored = await investmentsRepository(ctx).get(id);
      expect(stored?.valuations).toHaveLength(1);
      expect(stored?.currentValueMinor).toBe(100_000);
    });
  });

  it("confirmed zero remains distinct from unknown", async () => {
    await withTestDatabase(async (db) => {
      const ctx = createRepoContext(db, { now: () => NOW, deviceId: "test" });
      const id = await seedInvestment(db);

      await applyConfirmedDematValuation(ctx, {
        investmentId: id,
        currentValueMinor: 0,
        valuationDate: "2026-02-01",
        confirmed: true,
      });

      const stored = await investmentsRepository(ctx).get(id);
      expect(stored?.currentValueMinor).toBe(0);
      expect(stored?.lastValuationDate).toBe("2026-02-01");
    });
  });

  it("unconfirmed or invalid evidence is rejected and never becomes current", async () => {
    await withTestDatabase(async (db) => {
      const ctx = createRepoContext(db, { now: () => NOW, deviceId: "test" });
      const id = await seedInvestment(db);

      await expect(
        applyConfirmedDematValuation(ctx, {
          investmentId: id,
          currentValueMinor: 100_000,
          valuationDate: "2026-02-01",
          confirmed: false,
        }),
      ).rejects.toThrow(/Explicit confirmation/);

      await expect(
        applyConfirmedDematValuation(ctx, {
          investmentId: id,
          currentValueMinor: -500,
          valuationDate: "2026-02-01",
          confirmed: true,
        }),
      ).rejects.toThrow();

      await expect(
        applyConfirmedDematValuation(ctx, {
          investmentId: id,
          currentValueMinor: 100_000,
          valuationDate: "2026-02-30",
          confirmed: true,
        }),
      ).rejects.toThrow();

      const stored = await investmentsRepository(ctx).get(id);
      expect(stored?.currentValueMinor).toBeUndefined();
      expect(stored?.lastValuationDate).toBeUndefined();
      expect(stored?.valuations).toBeUndefined();
    });
  });

  it("valuation-only: no ledger transaction, no balance/acquisition side effects", async () => {
    await withTestDatabase(async (db) => {
      const ctx = createRepoContext(db, { now: () => NOW, deviceId: "test" });
      const id = await seedInvestment(db);

      const beforeTx = await countTransactions(db);
      const beforeEvents = await countEvents(db);

      await applyConfirmedDematValuation(ctx, {
        investmentId: id,
        currentValueMinor: 150_000,
        valuationDate: "2026-02-01",
        confirmed: true,
      });

      expect(await countTransactions(db)).toBe(beforeTx);
      expect(await countEvents(db)).toBe(beforeEvents);

      const stored = await investmentsRepository(ctx).get(id);
      expect(stored?.amountMinor).toBe(investment().amountMinor); // acquisition amount untouched
      expect(stored?.priorAmountMinor).toBe(0);
    });
  });

  it("investment not found throws", async () => {
    await withTestDatabase(async (db) => {
      const ctx = createRepoContext(db, { now: () => NOW, deviceId: "test" });
      await expect(
        applyConfirmedDematValuation(ctx, {
          investmentId: "ghost",
          currentValueMinor: 100_000,
          valuationDate: "2026-02-01",
          confirmed: true,
        }),
      ).rejects.toThrow(/Investment not found/);
    });
  });

  it("legacy v1 investment (amount, no reliable date) preserves current value", async () => {
    await withTestDatabase(async (db) => {
      const v1 = loadFixture("backup-v1-full.json") as {
        investments: Record<string, unknown>[];
      };
      Object.assign(v1.investments[0]!, { currentValue: 3200 }); // rupees → 320_000 paise
      expect((await importV1Backup(db, v1, { now: () => NOW })).ok).toBe(true);

      const ctx = createRepoContext(db, { now: () => NOW, deviceId: "test" });
      const stored = await investmentsRepository(ctx).get("inv-1");
      expect(stored?.currentValueMinor).toBe(320_000);
      expect(stored?.lastValuationDate).toBeUndefined();
    });
  });
});
