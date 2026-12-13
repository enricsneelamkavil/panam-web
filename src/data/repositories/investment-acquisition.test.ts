import { describe, expect, it } from "vitest";

import type { InvestmentAcquisition } from "@/domain/models/entities";
import { netWorthBreakdown } from "@/domain/services/aggregation";
import { investmentReturns } from "@/domain/services/investment";
import { summarizeInvestmentAcquisition } from "@/domain/services/investment-lots";
import { importV1Backup, importV2Backup } from "../backup/restore";
import { exportV2Backup } from "../backup/v2";
import { loadFixture, withTestDatabase } from "../testing/harness";
import { investmentsRepository } from "./investments";
import { createRepoContext } from "./run";

const acquisition = {
  lots: [
    {
      id: "first-lot",
      acquiredOn: "2025-01-15",
      quantity: "100",
      unitPriceDecimal: "50.125",
      grossAmountMinor: 501250,
      directCharges: {
        complete: true,
        items: [{ description: "Acquisition charge", amountMinor: 250 }],
      },
    },
    {
      id: "newer-lot",
      acquiredOn: "2026-02-01",
      quantity: "0.125000000001",
      unitPriceDecimal: "31.678901234567",
      directCharges: { complete: false, items: [] },
    },
  ],
  quantityComplete: false,
  costComplete: false,
} satisfies InvestmentAcquisition;

describe("investment acquisition persistence and backup", () => {
  it("preserves legacy history, stores lots without posting, and round-trips through native V2", async () => {
    await withTestDatabase(async (source) => {
      const v1 = loadFixture("backup-v1-full.json") as {
        investments: Record<string, unknown>[];
        investmentOccurrences: Record<string, unknown>[];
        transactions: Record<string, unknown>[];
      };
      Object.assign(v1.investments[0]!, {
        currentValue: 320000,
        lastValuationDate: "2026-03-12T18:30:00Z",
      });
      v1.investmentOccurrences[0]!.linkedTransactionID = v1.transactions[0]!.backupID;
      v1.investmentOccurrences.push({
        backupID: "io-future",
        dueDate: "2026-04-10T18:30:00Z",
        expectedAmount: 10000,
        isContributed: false,
        parentID: "inv-1",
        isBounced: false,
        isPaused: false,
      });
      expect((await importV1Backup(source, v1)).ok).toBe(true);
      const repo = investmentsRepository(createRepoContext(source));
      const [legacy] = await repo.list();
      expect(legacy).toBeDefined();
      expect(legacy).not.toHaveProperty("acquisition");
      expect(summarizeInvestmentAcquisition(legacy!.acquisition)).toEqual({
        ok: true,
        value: { quantity: { status: "unknown" }, costBasisMinor: { status: "unknown" } },
      });

      const legacyV2 = JSON.parse(await exportV2Backup(source)) as unknown;
      await withTestDatabase(async (target) => {
        expect((await importV2Backup(target, legacyV2)).ok).toBe(true);
        expect(await target.investments.get(legacy!.id)).toEqual(legacy);
      });

      const occurrences = await source.investmentOccurrences.toArray();
      const transactions = await source.transactions.toArray();
      const events = await source.events.toArray();
      const accounts = await source.accounts.toArray();
      expect(occurrences.some((row) => row.isContributed && row.linkedTransactionId)).toBe(true);
      expect(occurrences.some((row) => !row.isContributed)).toBe(true);
      const returns = investmentReturns(legacy!, occurrences, "2026-06-30");
      expect(returns).not.toBeNull();

      await repo.update(legacy!.id, { acquisition });
      source.close();
      await source.open();
      const saved = (await repo.get(legacy!.id))!;
      expect(saved).toEqual({ ...legacy, updatedAt: saved.updatedAt, acquisition });
      expect(await source.investmentOccurrences.toArray()).toEqual(occurrences);
      expect(await source.transactions.toArray()).toEqual(transactions);
      expect(await source.events.toArray()).toEqual(events);
      const afterAccounts = await source.accounts.toArray();
      expect(afterAccounts).toEqual(accounts);
      expect(netWorthBreakdown(afterAccounts)).toEqual(netWorthBreakdown(accounts));
      expect(investmentReturns(saved, occurrences, "2026-06-30")).toEqual(returns);
      expect(summarizeInvestmentAcquisition(saved.acquisition)).toEqual({
        ok: true,
        value: {
          quantity: { status: "partial", known: "100.125000000001" },
          costBasisMinor: { status: "partial", known: 501500 },
        },
      });

      const nativeV2 = JSON.parse(await exportV2Backup(source)) as unknown;
      await withTestDatabase(async (target) => {
        expect((await importV2Backup(target, nativeV2)).ok).toBe(true);
        expect(await target.investments.get(saved.id)).toEqual(saved);
        expect(await target.investmentOccurrences.toArray()).toEqual(occurrences);
        expect(await target.transactions.toArray()).toEqual(transactions);
        expect(await target.accounts.toArray()).toEqual(accounts);
      });

      await repo.update(saved.id, { symbol: "TEST" });
      expect((await repo.get(saved.id))?.acquisition).toEqual(acquisition);
      await repo.update(saved.id, { acquisition: undefined, symbol: undefined });
      expect(await repo.get(saved.id)).not.toHaveProperty("acquisition");
      expect((await repo.get(saved.id))?.symbol).toBeUndefined();
    });
  });

  it("rejects malformed lot data before IndexedDB writes or V2 restoration", async () => {
    await withTestDatabase(async (db) => {
      expect((await importV1Backup(db, loadFixture("backup-v1-full.json"))).ok).toBe(true);
      const repo = investmentsRepository(createRepoContext(db));
      const [legacy] = await repo.list();
      const backup = JSON.parse(await exportV2Backup(db));
      const lot = acquisition.lots[0]!;
      for (const invalidLot of [
        { ...lot, acquiredOn: "2025-02-29" },
        { ...lot, quantity: "100.00" },
        { ...lot, grossAmountMinor: 501249 },
        { ...lot, currency: "USD" },
      ]) {
        const invalid = { ...acquisition, lots: [invalidLot] };
        await expect(repo.update(legacy!.id, { acquisition: invalid })).rejects.toThrow();
        const result = await importV2Backup(db, {
          ...backup,
          investments: [{ ...legacy, acquisition: invalid }],
        });
        expect(result).toMatchObject({
          ok: false,
          error: { field: expect.stringContaining("acquisition") },
        });
        expect(await repo.get(legacy!.id)).toEqual(legacy);
      }
    });
  });
});
