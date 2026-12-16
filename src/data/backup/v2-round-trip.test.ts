/**
 * v2 full-fidelity round-trip — `10` Phase 2 acceptance + `09` §14.2.
 *
 * v2 is strict (`z.strictObject`), carries every entity field + complete
 * settings + `schemaVersion` + `deviceId`, uses integer paise, `id`, and
 * `localDate`, omits `events`, and rebuilds the projection. Round-trip:
 * source DB → `exportV2Backup` → `importV2Backup` → identical rows.
 *
 * NOTE (Checkpoint 2A): these are `fake-indexeddb` SIMULATED tests. They
 * prove transactional atomicity and rollback logic, NOT real-browser
 * tab-termination recovery — no claim is made that killing a browser tab
 * mid-import is proven here.
 */
import { describe, expect, it } from "vitest";

import { ENTITY_STORES, type StoreName } from "@/data/db/schema";
import { createTestDatabase, loadFixture, withTestDatabase } from "@/data/testing/harness";

import { diffRows, eventKey, V1_ROUND_TRIP_IGNORES } from "./diff";
import { importV1Backup, importV2Backup, snapshotDatabase } from "./restore";
import { exportV2Backup } from "./v2";

import { createRepoContext } from "@/data/repositories/run";
import { accountMappingsRepository, paymentMappingsRepository } from "@/data/repositories/account-mappings";
import { accountsRepository } from "@/data/repositories/accounts";
import { recordInvestmentDistribution } from "@/data/investment-distributions";
import { previewInvestmentDisposal } from "@/domain/services/investment-disposals";
import { investmentInclusiveNetWorth } from "@/domain/services/investment-net-worth";
import { startOfLocalDayInstant } from "@/domain/dates";
import type { DisposalEvidence, Investment } from "@/domain/models/entities";

const NOW = 1_772_000_000_000;
const EXPORTED_AT = 1_772_100_000_000;
const TABLES: readonly StoreName[] = [...ENTITY_STORES];

function v1Fixture(): Record<string, unknown> {
  return loadFixture("backup-v1-full.json") as Record<string, unknown>;
}

/** Build a rich source DB (via legacy v1 import) then v2-export it. */
async function seedSource(): Promise<{
  db: Awaited<ReturnType<typeof createTestDatabase>>;
  json: string;
}> {
  const test = await createTestDatabase();
  const imported = await importV1Backup(test.db, v1Fixture(), { now: () => NOW });
  if (!imported.ok) throw new Error(`seed failed: ${imported.error.message}`);
  const json = await exportV2Backup(test.db, { now: EXPORTED_AT, deviceId: "roundtrip" });
  return { db: test, json };
}

describe("v2 export → import full-fidelity round-trip", () => {
  it("emits schemaVersion 2 + every entity + complete settings, no events, no v1 keys", async () => {
    const { db, json } = await seedSource();
    try {
      const payload = JSON.parse(json) as Record<string, unknown>;
      expect(payload.schemaVersion).toBe(2);
      expect(payload.exportedAt).toBe(EXPORTED_AT);
      expect(payload.deviceId).toBe("roundtrip");
      expect(payload.version).toBeUndefined(); // not a v1 file
      expect(payload).not.toHaveProperty("events");
      for (const table of TABLES) expect(Array.isArray(payload[table])).toBe(true);
      expect(payload.settings).toBeTypeOf("object");
      expect(payload.settings).not.toBeNull();
    } finally {
      await db.destroy();
    }
  });

  it("re-imports into a fresh DB with identical entity rows + settings", async () => {
    const a = await createTestDatabase();
    const b = await createTestDatabase();
    try {
      const imported = await importV1Backup(a.db, v1Fixture(), { now: () => NOW });
      expect(imported.ok).toBe(true);
      const artwork =
        "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jKZkAAAAASUVORK5CYII=";
      const account = await a.db.accounts.toCollection().first();
      expect(account).toBeDefined();
      await a.db.accounts.update(account!.id, { cardArtwork: artwork, logoImage: artwork });
      await a.db.settings.update("app", { upiLogos: { Example: artwork } });
      const json = await exportV2Backup(a.db, { now: EXPORTED_AT, deviceId: "roundtrip" });

      const result = await importV2Backup(b.db, JSON.parse(json) as Record<string, unknown>, {
        now: () => NOW,
        deviceId: "roundtrip",
      });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.value.version).toBe(2);
      expect(result.value.parse).toBeNull(); // strict v2 has no lossy-default report

      for (const table of TABLES) {
        const before = await a.db.table(table).toArray();
        const after = await b.db.table(table).toArray();
        // v2 carries every field; only nothing is ignored for entities.
        expect(
          diffRows(table, before, after, {
            ignore: new Set<string>(),
            keyOf: (row) => (row as { id: string }).id,
          }),
        ).toEqual([]);
      }

      // events are NOT carried; projection rebuilt identically (only id/ts regenerate).
      const eventsBefore = await a.db.events.toArray();
      const eventsAfter = await b.db.events.toArray();
      expect(
        diffRows("events", eventsBefore, eventsAfter, {
          ignore: V1_ROUND_TRIP_IGNORES.events ?? new Set<string>(),
          keyOf: eventKey,
        }),
      ).toEqual([]);
      expect(await b.db.events.count()).toBe(await a.db.events.count());

      // complete settings row round-trips exactly.
      const settingsA = await a.db.settings.get("app");
      const settingsB = await b.db.settings.get("app");
      expect(settingsB).toEqual(settingsA);
    } finally {
      await a.destroy();
      await b.destroy();
    }
  });

  it("exporting twice with the same clock is byte-identical (deterministic sorted keys)", async () => {
    await withTestDatabase(async (db) => {
      const imported = await importV1Backup(db, v1Fixture(), { now: () => NOW });
      expect(imported.ok).toBe(true);
      const first = await exportV2Backup(db, { now: EXPORTED_AT, deviceId: "x" });
      const second = await exportV2Backup(db, { now: EXPORTED_AT, deviceId: "x" });
      expect(first).toBe(second);
    });
  });

  it("preserves optional security identifiers through a v2 round trip", async () => {
    await withTestDatabase(async (db) => {
      await db.investments.add({
        id: "inv-1",
        instrumentType: "stock",
        name: "Reliance",
        amountMinor: 100_000,
        date: "2026-01-01",
        note: "",
        isRecurring: false,
        isActive: true,
        isPaused: false,
        autopayEnabled: false,
        priorAmountMinor: 0,
        isin: "INE002A01018",
        symbol: "RELIANCE",
        createdAt: NOW,
        updatedAt: NOW,
        deviceId: "dev",
      });
      await db.investments.add({
        id: "inv-2",
        instrumentType: "mutualFund",
        name: "Index Fund",
        amountMinor: 50_000,
        date: "2026-02-01",
        note: "",
        isRecurring: false,
        isActive: true,
        isPaused: false,
        autopayEnabled: false,
        priorAmountMinor: 0,
        createdAt: NOW,
        updatedAt: NOW,
        deviceId: "dev",
      });
      const json = await exportV2Backup(db, { now: EXPORTED_AT, deviceId: "roundtrip" });
      const payload = JSON.parse(json) as Record<string, unknown>;
      const inv1 = (payload.investments as Array<Record<string, unknown>>).find(
        (row) => row.id === "inv-1",
      );
      const inv2 = (payload.investments as Array<Record<string, unknown>>).find(
        (row) => row.id === "inv-2",
      );
      expect(inv1?.isin).toBe("INE002A01018");
      expect(inv1?.symbol).toBe("RELIANCE");
      expect(inv2?.isin).toBeUndefined();
      expect(inv2?.symbol).toBeUndefined();

      const b = await createTestDatabase();
      try {
        const result = await importV2Backup(b.db, payload, { now: () => NOW });
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        const restored1 = await b.db.investments.get("inv-1");
        const restored2 = await b.db.investments.get("inv-2");
        expect(restored1?.isin).toBe("INE002A01018");
        expect(restored1?.symbol).toBe("RELIANCE");
        expect(restored1?.amountMinor).toBe(100_000);
        expect(restored2?.isin).toBeUndefined();
        expect(restored2?.symbol).toBeUndefined();
        expect(restored2?.amountMinor).toBe(50_000);
      } finally {
        await b.destroy();
      }
    });
  });

  it("preserves valuation history through a v2 round trip", async () => {
    await withTestDatabase(async (db) => {
      await db.investments.add({
        id: "inv-1",
        instrumentType: "stock",
        name: "Reliance",
        amountMinor: 100_000,
        date: "2026-01-01",
        note: "",
        isRecurring: false,
        isActive: true,
        isPaused: false,
        autopayEnabled: false,
        priorAmountMinor: 0,
        currentValueMinor: 150_000,
        lastValuationDate: "2026-04-01",
        createdAt: NOW,
        updatedAt: NOW,
        deviceId: "dev",
        valuations: [
          {
            id: "v-1",
            source: "demat",
            valuationDate: "2026-01-15",
            marketValueMinor: 120_000,
            confirmed: true,
            createdAt: NOW,
          },
          {
            id: "v-2",
            source: "manual",
            valuationDate: "2026-04-01",
            marketValueMinor: 150_000,
            confirmed: true,
            createdAt: NOW,
          },
        ],
      });
      const json = await exportV2Backup(db, { now: EXPORTED_AT, deviceId: "roundtrip" });
      const payload = JSON.parse(json) as Record<string, unknown>;
      const inv1 = (payload.investments as Array<Record<string, unknown>>).find(
        (row) => row.id === "inv-1",
      );
      expect(inv1).toBeDefined();
      const vals = (inv1 as Record<string, unknown>).valuations as Array<Record<string, unknown>>;
      expect(vals).toHaveLength(2);
      expect(vals[0]!.marketValueMinor).toBe(120_000);
      expect(vals[1]!.marketValueMinor).toBe(150_000);

      const b = await createTestDatabase();
      try {
        const result = await importV2Backup(b.db, payload, { now: () => NOW });
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        const restored = await b.db.investments.get("inv-1");
        expect(restored?.currentValueMinor).toBe(150_000);
        expect(restored?.lastValuationDate).toBe("2026-04-01");
        expect(restored?.valuations).toHaveLength(2);
        expect(
          (restored?.valuations as unknown as Array<Record<string, unknown>>)[1]!.marketValueMinor,
        ).toBe(150_000);
      } finally {
        await b.destroy();
      }
    });
  });

  it("preserves investment-inclusive net worth completeness indicators through fresh V2 restore", async () => {
    const today = "2026-12-15";
    await withTestDatabase(async (db) => {
      await db.accounts.add({
        id: "acct-1",
        name: "Bank",
        type: "bank",
        balanceMinor: 100_000,
        createdAt: NOW,
        updatedAt: NOW,
        deviceId: "dev",
      });
      await db.accounts.add({
        id: "acct-2",
        name: "Card",
        type: "creditCard",
        balanceMinor: 30_000,
        createdAt: NOW,
        updatedAt: NOW,
        deviceId: "dev",
      });
      const base = (id: string, accountId: string | undefined) => ({
        id,
        instrumentType: "mutualFund" as const,
        name: "Holding",
        amountMinor: 0,
        date: "2026-01-01",
        note: "",
        isRecurring: false,
        isActive: true,
        isPaused: false,
        autopayEnabled: false,
        priorAmountMinor: 0,
        ...(accountId === undefined ? {} : { accountId }),
        createdAt: NOW,
        updatedAt: NOW,
        deviceId: "dev",
      });
      // standalone holding with reliable confirmed value
      await db.investments.add({
        ...base("inv-1", undefined),
        valuations: [
          {
            id: "v1",

            valuationDate: "2026-01-01",
            marketValueMinor: 150_000,
            confirmed: true,
            createdAt: NOW,
          },
        ],
      });
      // account-linked holding: value uncertain (overlap not confirmed)
      await db.investments.add({
        ...base("inv-2", "acct-1"),
        currentValueMinor: 80_000,
        lastValuationDate: "2026-01-01",
        valuations: [
          {
            id: "v2",

            valuationDate: "2026-01-01",
            marketValueMinor: 80_000,
            confirmed: true,
            createdAt: NOW,
          },
        ],
      });
      // unresolved same-date valuation conflict
      await db.investments.add({
        ...base("inv-3", undefined),
        valuations: [
          {
            id: "v3a",

            valuationDate: "2026-04-01",
            marketValueMinor: 100_000,
            confirmed: true,
            createdAt: NOW,
          },
          {
            id: "v3b",

            valuationDate: "2026-04-01",
            marketValueMinor: 120_000,
            confirmed: true,
            createdAt: NOW,
          },
        ],
        valuationConflict: {
          valuationDate: "2026-04-01",
          resolved: false,
          conflictingAmounts: [100_000, 120_000],
        },
      });
      // holding with no value evidence at all
      await db.investments.add({ ...base("inv-4", undefined) });

      const accounts = await db.accounts.toArray();
      const investments = await db.investments.toArray();
      const source = investmentInclusiveNetWorth(accounts, investments, today);
      expect(source.accountBasedMinor).toBe(70_000);
      expect(source.reliableInvestmentValueMinor).toBe(150_000);
      expect(source.uncertainInvestmentValueMinor).toBe(80_000);
      expect(source.investmentInclusiveMinor).toBe(220_000);
      expect(source.incompleteValuation).toBe(true);
      expect(source.conflictingValuation).toBe(true);

      const json = await exportV2Backup(db, { now: EXPORTED_AT, deviceId: "roundtrip" });
      const payload = JSON.parse(json) as Record<string, unknown>;

      const b = await createTestDatabase();
      try {
        const result = await importV2Backup(b.db, payload, { now: () => NOW });
        expect(result.ok).toBe(true);
        if (!result.ok) return;

        const restoredAccounts = await b.db.accounts.toArray();
        const restoredInvestments = await b.db.investments.toArray();
        const restored = investmentInclusiveNetWorth(restoredAccounts, restoredInvestments, today);
        expect(restored.accountBasedMinor).toBe(source.accountBasedMinor);
        expect(restored.reliableInvestmentValueMinor).toBe(source.reliableInvestmentValueMinor);
        expect(restored.uncertainInvestmentValueMinor).toBe(source.uncertainInvestmentValueMinor);
        expect(restored.investmentInclusiveMinor).toBe(source.investmentInclusiveMinor);
        expect(restored.incompleteValuation).toBe(source.incompleteValuation);
        expect(restored.conflictingValuation).toBe(source.conflictingValuation);
      } finally {
        await b.destroy();
      }
    });
  });

  it("round-trips confirmed accountMappings through v2 export/restore with no financial changes", async () => {
    await withTestDatabase(async (db) => {
      const ctx = createRepoContext(db, { now: () => NOW });
      const accounts = accountsRepository(ctx);
      const mappings = accountMappingsRepository(ctx);
      const bank = await accounts.create({
        name: "HDFC Bank",
        type: "bank",
        balanceMinor: 0,
        lastFourDigits: "1234",
      });
      const confirmed = await mappings.confirm(
        { institution: "hdfc bank", accountType: "bank", lastFourDigits: "1234" },
        bank.id,
        NOW,
      );
      expect(confirmed.ok).toBe(true);

      const json = await exportV2Backup(db, { now: EXPORTED_AT, deviceId: "roundtrip" });
      const payload = JSON.parse(json) as Record<string, unknown>;
      const exportedMappings = (payload.settings as Record<string, unknown>).accountMappings as
        | Array<Record<string, unknown>>
        | undefined;
      expect(exportedMappings).toHaveLength(1);

      const b = await createTestDatabase();
      try {
        const result = await importV2Backup(b.db, payload, { now: () => NOW });
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        const restored = await accountMappingsRepository(
          createRepoContext(b.db, { now: () => NOW }),
        ).list();
        expect(restored).toHaveLength(1);
        expect(restored[0]!.targetAccountId).toBe(bank.id);
        expect(restored[0]!.sourceKey).toBe("hdfc bank|bank|1234");

        // unrelated owner settings preserved
        const settingsB = await b.db.settings.get("app");
        expect(settingsB).toBeDefined();
        expect(settingsB!.currency).toBe("INR");
        expect(settingsB!.timezone).toBe("Asia/Kolkata");

        // no financial posting caused by mapping data
        expect(await b.db.accounts.count()).toBe(1);
        expect(await b.db.transactions.count()).toBe(0);
        expect(await b.db.investments.count()).toBe(0);
      } finally {
        await b.destroy();
      }
    });
  });

  it("round-trips confirmed paymentMappings through v2 export/restore with no financial changes", async () => {
    await withTestDatabase(async (db) => {
      const ctx = createRepoContext(db, { now: () => NOW });
      const accounts = accountsRepository(ctx);
      const mappings = paymentMappingsRepository(ctx);
      const bank = await accounts.create({
        name: "HDFC Bank",
        type: "bank",
        balanceMinor: 0,
        lastFourDigits: "1234",
      });
      const confirmed = await mappings.confirm(
        { institution: "hdfc bank", accountType: "bank", lastFourDigits: "1234" },
        bank.id,
        NOW,
      );
      expect(confirmed.ok).toBe(true);

      const json = await exportV2Backup(db, { now: EXPORTED_AT, deviceId: "roundtrip" });
      const payload = JSON.parse(json) as Record<string, unknown>;
      const exportedMappings = (payload.settings as Record<string, unknown>).paymentMappings as
        | Array<Record<string, unknown>>
        | undefined;
      expect(exportedMappings).toHaveLength(1);

      const b = await createTestDatabase();
      try {
        const result = await importV2Backup(b.db, payload, { now: () => NOW });
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        const restored = await paymentMappingsRepository(
          createRepoContext(b.db, { now: () => NOW }),
        ).list();
        expect(restored).toHaveLength(1);
        expect(restored[0]!.targetAccountId).toBe(bank.id);
        expect(restored[0]!.sourceKey).toBe("hdfc bank|bank|1234");

        // unrelated owner settings preserved
        const settingsB = await b.db.settings.get("app");
        expect(settingsB).toBeDefined();
        expect(settingsB!.currency).toBe("INR");
        expect(settingsB!.timezone).toBe("Asia/Kolkata");

        // accountMappings untouched by paymentMappings round-trip
        const accountMappings = await accountMappingsRepository(
          createRepoContext(b.db, { now: () => NOW }),
        ).list();
        expect(accountMappings).toHaveLength(0);

        // no financial posting caused by mapping data
        expect(await b.db.accounts.count()).toBe(1);
        expect(await b.db.transactions.count()).toBe(0);
        expect(await b.db.investments.count()).toBe(0);
      } finally {
        await b.destroy();
      }
    });
  });

  it("round-trips confirmed investment disposals with FIFO allocations and a linked transaction", async () => {
    await withTestDatabase(async (db) => {
      const accountId = "acct-1";
      const investmentId = "inv-1";
      const disposalId = "disp-1";
      // The proceeds credit transaction must carry the disposal identity (FI2.5-style link):
      // its id equals the disposal id and its occurredAt is the sale date's start.
      const transactionId = disposalId;
      const lotId = "lot-1";

      await db.accounts.add({
        id: accountId,
        name: "Synthetic account",
        type: "bank",
        balanceMinor: 0,
        createdAt: NOW,
        updatedAt: NOW,
        deviceId: "dev",
      });
      // Build a holding with a confirmed acquisition, then derive a disposal through
      // the domain preview so the recorded FIFO allocations are guaranteed consistent.
      const holding: Investment = {
        id: investmentId,
        instrumentType: "stock",
        name: "Reliance",
        amountMinor: 1_000_000,
        date: "2026-01-01",
        note: "",
        isRecurring: false,
        isActive: true,
        isPaused: false,
        autopayEnabled: false,
        priorAmountMinor: 0,
        accountId,
        createdAt: NOW,
        updatedAt: NOW,
        deviceId: "dev",
        acquisition: {
          lots: [
            {
              id: lotId,
              quantity: "10",
              acquiredOn: "2026-01-01",
              grossAmountMinor: 800_000,
              directCharges: { complete: true, items: [] },
            },
          ],
          quantityComplete: true,
          costComplete: true,
        },
        disposals: [],
      };
      const evidence: DisposalEvidence = {
        id: disposalId,
        investmentId,
        disposedOn: "2026-06-01",
        quantity: "10",
        grossAmountMinor: 1_000_000,
        directCharges: [],
        proceeds: { kind: "funded", accountId, transactionId: disposalId },
      };
      const planned = previewInvestmentDisposal(holding, evidence);
      expect(planned.ok).toBe(true);
      if (!planned.ok) return;
      const disposal = planned.value;
      await db.investments.add({
        ...holding,
        disposals: [disposal],
      });
      await db.transactions.add({
        id: transactionId,
        accountId,
        amountMinor: disposal.netProceedsMinor,
        occurredAt: startOfLocalDayInstant("2026-06-01"),
        localDate: "2026-06-01",
        note: "Sale proceeds",
        type: "income",
        isSplit: false,
        isLendingRepayment: false,
        isCardPaymentSettlement: false,
        investmentDisposal: { investmentId, disposalId },
        createdAt: NOW,
        updatedAt: NOW,
        deviceId: "dev",
      });

      const json = await exportV2Backup(db, { now: EXPORTED_AT, deviceId: "roundtrip" });
      const payload = JSON.parse(json) as Record<string, unknown>;
      const inv = (payload.investments as Array<Record<string, unknown>>).find(
        (row) => row.id === investmentId,
      );
      expect(inv).toBeDefined();
      const disposals = (inv as Record<string, unknown>).disposals as Array<Record<string, unknown>>;
      expect(disposals).toHaveLength(1);
      expect(disposals[0]!.quantity).toBe("10");
      expect(disposals[0]!.realizedGainMinor).toBe(200_000);
      expect(disposals[0]!.allocations).toHaveLength(1);
      expect(
        (disposals[0]!.allocations as unknown as Array<Record<string, unknown>>)[0]!.costMinor,
      ).toBe(800_000);
      const exportedTxns = (payload.transactions as Array<Record<string, unknown>>).filter(
        (row) => row.id === transactionId,
      );
      expect(exportedTxns).toHaveLength(1);
      expect((exportedTxns[0] as Record<string, unknown>).investmentDisposal).toEqual({
        investmentId,
        disposalId,
      });

      const b = await createTestDatabase();
      try {
        const result = await importV2Backup(b.db, payload, { now: () => NOW });
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        const restored = await b.db.investments.get(investmentId);
        expect(restored?.disposals).toHaveLength(1);
        expect(restored?.disposals?.[0]!.quantity).toBe("10");
        expect(restored?.disposals?.[0]!.realizedGainMinor).toBe(200_000);
        expect(restored?.disposals?.[0]!.allocations).toHaveLength(1);
        const restoredAllocation = (
          restored?.disposals?.[0]!.allocations as unknown as Array<Record<string, unknown>>
        )[0]!;
        expect(restoredAllocation.costMinor).toBe(800_000);
        const restoredTxn = await b.db.transactions.get(transactionId);
        expect(restoredTxn?.investmentDisposal).toEqual({ investmentId, disposalId });
        // No duplicate ledger effects: disposal evidence + one linked transaction only.
        expect(await b.db.transactions.count()).toBe(1);
        expect(await b.db.investments.count()).toBe(1);
      } finally {
        await b.destroy();
      }
    });
  });

  it("round-trips distributions: cash dividend with withholding and reinvestment, standalone fee, actual tax, and a linked transaction", async () => {
    await withTestDatabase(async (db) => {
      const accountId = "acct-dist";
      const investmentId = "inv-dist";
      const dividendId = "div-1";
      const dividendTxId = "tx-div-1";
      const feeId = "fee-1";
      const feeTxId = "tx-fee-1";
      const taxId = "tax-1";
      const linkedTxId = "tx-linked-1";

      await db.accounts.add({
        id: accountId,
        name: "Distribution account",
        type: "bank",
        balanceMinor: 1_000_000,
        createdAt: NOW,
        updatedAt: NOW,
        deviceId: "dev",
      });

      const holding: Investment = {
        id: investmentId,
        instrumentType: "mutualFund",
        name: "Distribution Fund",
        amountMinor: 1_000_000,
        date: "2026-01-01",
        note: "",
        isRecurring: false,
        isActive: true,
        isPaused: false,
        autopayEnabled: false,
        priorAmountMinor: 0,
        accountId,
        createdAt: NOW,
        updatedAt: NOW,
        deviceId: "dev",
        acquisition: {
          lots: [
            {
              id: "lot-1",
              quantity: "10",
              acquiredOn: "2026-01-10",
              grossAmountMinor: 1_000_000,
              directCharges: { complete: true, items: [] },
            },
          ],
          quantityComplete: true,
          costComplete: true,
        },
        distributions: [],
      };
      await db.investments.add(holding);

      // Pre-post the linked transaction that a historical/linked distribution references.
      await db.transactions.add({
        id: linkedTxId,
        accountId,
        amountMinor: 20_000,
        occurredAt: startOfLocalDayInstant("2026-04-01"),
        localDate: "2026-04-01",
        note: "Prior dividend credit",
        type: "income",
        isSplit: false,
        isLendingRepayment: false,
        isCardPaymentSettlement: false,
        createdAt: NOW,
        updatedAt: NOW,
        deviceId: "dev",
      });

      const ctx = createRepoContext(db, { now: () => NOW });

      const dividend = await recordInvestmentDistribution(ctx, {
        id: dividendId,
        investmentId,
        occurredOn: "2026-04-15",
        kind: "cashDividend",
        grossAmountMinor: 60_000,
        withheldAmountMinor: 6_000,
        netAmountMinor: 54_000,
        proceeds: { kind: "funded", accountId, transactionId: dividendTxId },
        reinvestment: {
          lotId: "lot-reinvest-1",
          acquiredOn: "2026-04-15",
          quantity: "1.5",
          unitPriceDecimal: "36000",
          costMinor: 54_000,
        },
      });
      expect(dividend.ok).toBe(true);

      const fee = await recordInvestmentDistribution(ctx, {
        id: feeId,
        investmentId,
        occurredOn: "2026-04-16",
        kind: "fee",
        grossAmountMinor: 3_000,
        netAmountMinor: 3_000,
        proceeds: { kind: "funded", accountId, transactionId: feeTxId },
      });
      expect(fee.ok).toBe(true);

      const tax = await recordInvestmentDistribution(ctx, {
        id: taxId,
        investmentId,
        occurredOn: "2026-04-17",
        kind: "tax",
        grossAmountMinor: 2_000,
        netAmountMinor: 2_000,
        proceeds: { kind: "historical" },
      });
      expect(tax.ok).toBe(true);

      const linked = await recordInvestmentDistribution(ctx, {
        id: "linked-1",
        investmentId,
        occurredOn: "2026-04-01",
        kind: "cashDividend",
        grossAmountMinor: 20_000,
        netAmountMinor: 20_000,
        proceeds: { kind: "linked", accountId, transactionId: linkedTxId },
      });
      expect(linked.ok).toBe(true);

      const json = await exportV2Backup(db, { now: EXPORTED_AT, deviceId: "roundtrip" });
      const payload = JSON.parse(json) as Record<string, unknown>;
      const inv = (payload.investments as Array<Record<string, unknown>>).find(
        (row) => row.id === investmentId,
      );
      expect(inv).toBeDefined();
      const distributions = (inv as Record<string, unknown>).distributions as Array<
        Record<string, unknown>
      >;
      expect(distributions).toHaveLength(4);
      expect(
        distributions.find((d) => d.id === dividendId)!.withheldAmountMinor,
      ).toBe(6_000);
      expect(
        distributions.find((d) => d.id === dividendId)!.netAmountMinor,
      ).toBe(54_000);
      expect(
        (distributions.find((d) => d.id === dividendId) as Record<string, unknown>).reinvestment,
      ).toEqual({
        lotId: "lot-reinvest-1",
        acquiredOn: "2026-04-15",
        quantity: "1.5",
        unitPriceDecimal: "36000",
        costMinor: 54_000,
      });
      const exportedTxns = payload.transactions as Array<Record<string, unknown>>;
      // Funded dividend income + funded fee expense + the linked transaction all
      // carry the reciprocal distribution link; historical posts nothing new.
      expect(
        exportedTxns.filter((t) => t.investmentDistribution).length,
      ).toBe(3);
      expect(
        exportedTxns.find((t) => t.id === dividendTxId)?.investmentDistribution,
      ).toEqual({ investmentId, distributionId: dividendId });

      const b = await createTestDatabase();
      try {
        const result = await importV2Backup(b.db, payload, { now: () => NOW });
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        const restored = await b.db.investments.get(investmentId);
        expect(restored?.distributions).toHaveLength(4);
        const restoredDividend = restored!.distributions!.find((d) => d.id === dividendId)!;
        expect(restoredDividend.withheldAmountMinor).toBe(6_000);
        expect(restoredDividend.netAmountMinor).toBe(54_000);
        expect(restoredDividend.reinvestment!.costMinor).toBe(54_000);
        const restoredFee = restored!.distributions!.find((d) => d.id === feeId)!;
        expect(restoredFee.kind).toBe("fee");
        const restoredTax = restored!.distributions!.find((d) => d.id === taxId)!;
        expect(restoredTax.kind).toBe("tax");
        const restoredLinked = restored!.distributions!.find((d) => d.id === "linked-1")!;
        expect(restoredLinked.proceeds.kind).toBe("linked");

        // Correct balances and no duplicate ledger effects.
        const account = await b.db.accounts.get(accountId);
        expect(account!.balanceMinor).toBe(1_000_000 + 54_000 - 3_000);
        expect(await b.db.transactions.count()).toBe(3); // linked pre-post + dividend + fee
        expect(await b.db.investments.count()).toBe(1);
        const restoredTxn = await b.db.transactions.get(dividendTxId);
        expect(restoredTxn?.investmentDistribution).toEqual({
          investmentId,
          distributionId: dividendId,
        });
      } finally {
        await b.destroy();
      }
    });
  });

  it("strictly rejects malformed distribution evidence on restore without touching data", async () => {
    await withTestDatabase(async (db) => {
      const accountId = "acct-mal";
      const investmentId = "inv-mal";

      await db.accounts.add({
        id: accountId,
        name: "Mal account",
        type: "bank",
        balanceMinor: 42_000,
        createdAt: NOW,
        updatedAt: NOW,
        deviceId: "dev",
      });
      await db.investments.add({
        id: investmentId,
        instrumentType: "mutualFund",
        name: "Mal Fund",
        amountMinor: 1_000_000,
        date: "2026-01-01",
        note: "",
        isRecurring: false,
        isActive: true,
        isPaused: false,
        autopayEnabled: false,
        priorAmountMinor: 0,
        accountId,
        createdAt: NOW,
        updatedAt: NOW,
        deviceId: "dev",
        distributions: [
          {
            id: "mal-1",
            investmentId,
            occurredOn: "2026-04-15",
            kind: "cashDividend",
            grossAmountMinor: 10_000,
            withheldAmountMinor: 1_000,
            // Net deliberately does not equal gross − withholding: malformed evidence.
            netAmountMinor: 9_500,
            proceeds: { kind: "historical" },
          },
        ],
      });

      const json = await exportV2Backup(db, { now: EXPORTED_AT, deviceId: "roundtrip" });
      const payload = JSON.parse(json) as Record<string, unknown>;

      const fresh = await createTestDatabase();
      try {
        const result = await importV2Backup(fresh.db, payload, { now: () => NOW });
        // Malformed distribution evidence is rejected before any write.
        expect(result.ok).toBe(false);
        expect(await fresh.db.accounts.count()).toBe(0);
      } finally {
        await fresh.destroy();
      }

      // Source DB is untouched by the failed import attempt.
      const source = await db.investments.get(investmentId);
      expect(source?.distributions).toHaveLength(1);
    });
  });
});

describe("v2 strictness — corrupted backups rejected before any write", () => {
  it("rejects invalid JSON / non-object / unsupported schemaVersion without touching data", async () => {
    await withTestDatabase(async (db) => {
      await db.accounts.put({
        id: "keep-1",
        name: "Untouched",
        type: "bank",
        balanceMinor: 42_000,
        createdAt: NOW,
        updatedAt: NOW,
        deviceId: "test",
      });

      for (const bad of [
        "{not json",
        "[]",
        "null",
        JSON.stringify({ schemaVersion: 1, version: 1 }),
        JSON.stringify({ schemaVersion: 3 }),
      ]) {
        const result = await importV2Backup(db, bad, { now: () => NOW });
        expect(result.ok).toBe(false);
      }
      expect(await db.accounts.count()).toBe(1);
      expect((await db.accounts.get("keep-1"))?.balanceMinor).toBe(42_000);
    });
  });

  it("rejects unknown keys (strict), duplicate ids, dangling refs, missing fields", async () => {
    const { db: src, json } = await seedSource();
    await src.destroy();
    const base = JSON.parse(json) as Record<string, unknown>;

    await withTestDatabase(async (db) => {
      await db.accounts.put({
        id: "keep-1",
        name: "Untouched",
        type: "bank",
        balanceMinor: 42_000,
        createdAt: NOW,
        updatedAt: NOW,
        deviceId: "test",
      });

      // unknown key on a strict row
      const unknown = structuredClone(base);
      (unknown.accounts as Array<Record<string, unknown>>)[0]!.futureField = "x";
      // duplicate id
      const dup = structuredClone(base);
      const accs = dup.accounts as Array<Record<string, unknown>>;
      accs.push({ ...accs[0]! });
      // dangling reference
      const dangling = structuredClone(base);
      (dangling.transactions as Array<Record<string, unknown>>)[0]!.accountId = "ghost";
      // missing required field
      const missing = structuredClone(base);
      delete (missing.accounts as Array<Record<string, unknown>>)[0]!.name;

      for (const bad of [unknown, dup, dangling, missing]) {
        const result = await importV2Backup(db, bad, { now: () => NOW });
        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.error.code).toBe("import.invalid-backup");
      }
      // existing data untouched across all rejected attempts
      expect(await db.accounts.count()).toBe(1);
      expect((await db.accounts.get("keep-1"))?.name).toBe("Untouched");
    });
  });

  it("rejects duplicate valuation ids within an investment without touching data", async () => {
    const { db: src, json } = await seedSource();
    await src.destroy();
    const base = JSON.parse(json) as Record<string, unknown>;

    await withTestDatabase(async (db) => {
      await db.accounts.put({
        id: "keep-1",
        name: "Untouched",
        type: "bank",
        balanceMinor: 42_000,
        createdAt: NOW,
        updatedAt: NOW,
        deviceId: "test",
      });

      const bad = structuredClone(base);
      const inv = (bad.investments as Array<Record<string, unknown>>)[0]!;
      inv.valuations = [
        {
          id: "v-1",
          source: "d",
          valuationDate: "2026-01-01",
          marketValueMinor: 100_000,
          confirmed: true,
          createdAt: NOW,
        },
        {
          id: "v-1",
          source: "d",
          valuationDate: "2026-01-02",
          marketValueMinor: 200_000,
          confirmed: true,
          createdAt: NOW,
        },
      ];

      const result = await importV2Backup(db, bad, { now: () => NOW });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe("import.invalid-backup");
      // no checkpoint advancement / no write: pre-existing data untouched
      expect(await db.accounts.count()).toBe(1);
      expect((await db.accounts.get("keep-1"))?.name).toBe("Untouched");
    });
  });

  describe("CC2-A: shared credit-limit groups round-trip", () => {
    it("exports and re-imports groups, group IDs on accounts, and authoritative limits", async () => {
      const a = await createTestDatabase();
      const b = await createTestDatabase();
      try {
        const NOW_ = 1_772_000_000_000;

        // Seed DB a with two groups and members
        await a.db.creditLimitGroups.add({
          id: "grp-family",
          name: "Family Cards",
          creditLimitMinor: 150_000,
          createdAt: NOW_,
          updatedAt: NOW_,
          deviceId: "test",
        });
        await a.db.creditLimitGroups.add({
          id: "grp-business",
          name: "Business Cards",
          creditLimitMinor: 300_000,
          createdAt: NOW_,
          updatedAt: NOW_,
          deviceId: "test",
        });
        await a.db.accounts.add({
          id: "card-1",
          type: "creditCard",
          name: "Card 1",
          balanceMinor: 30_000,
          creditLimitGroupId: "grp-family",
          createdAt: NOW_,
          updatedAt: NOW_,
          deviceId: "test",
        });
        await a.db.accounts.add({
          id: "card-2",
          type: "creditCard",
          name: "Card 2",
          balanceMinor: 20_000,
          creditLimitGroupId: "grp-family",
          createdAt: NOW_,
          updatedAt: NOW_,
          deviceId: "test",
        });
        await a.db.accounts.add({
          id: "card-3",
          type: "creditCard",
          name: "Card 3",
          balanceMinor: 50_000,
          creditLimitGroupId: "grp-business",
          createdAt: NOW_,
          updatedAt: NOW_,
          deviceId: "test",
        });
        await a.db.settings.put({
          id: "app",
          salaryDay: 1,
          salaryDayMode: "first",
          autoLockMinutes: 5,
          biometricLockEnabled: false,
          autoBackupEnabled: false,
          autoBackupHour: 0,
          autopayHour: 0,
          autoEmailFetchEnabled: false,
          autoEmailFetchHour: 0,
          dailyReminderEnabled: false,
          dailyReminderHour: 0,
          dailyReminderMinute: 0,
          gmailSenderTerms: "",
          gmailStatementSenderTerms: "",
          gmailDematSenderTerms: "",
          knownUPIApps: "",
          dashboardSectionOrder: [],
          dashboardHiddenSections: [],
          hideAutoRecurringTransactions: false,
          amountsHidden: false,
          categoryColorPaletteOrder: [],
          timezone: "Asia/Kolkata",
          currency: "INR",
          aiProvider: "none",
          onboardingCompleted: false,
          accountMappings: [],
          paymentMappings: [],
          updatedAt: NOW_,
        });

        const json = await exportV2Backup(a.db, { now: EXPORTED_AT, deviceId: "roundtrip" });
        const payload = JSON.parse(json) as Record<string, unknown>;
        expect(payload.schemaVersion).toBe(2);
        expect(Array.isArray(payload.creditLimitGroups)).toBe(true);
        expect((payload.creditLimitGroups as unknown[]).length).toBe(2);

        const family = (payload.creditLimitGroups as Array<Record<string, unknown>>).find(
          (g) => g.id === "grp-family",
        );
        expect(family?.name).toBe("Family Cards");
        expect(family?.creditLimitMinor).toBe(150_000);

        const card1 = (payload.accounts as Array<Record<string, unknown>>).find(
          (a) => a.id === "card-1",
        );
        expect(card1?.creditLimitGroupId).toBe("grp-family");
        expect(card1?.creditLimitMinor).toBeUndefined();

        const result = await importV2Backup(b.db, JSON.parse(json) as Record<string, unknown>, {
          now: () => NOW_,
          deviceId: "roundtrip",
        });
        expect(result.ok).toBe(true);
        if (!result.ok) return;

        // Groups round-trip exactly
        const groupsB = await b.db.creditLimitGroups.toArray();
        expect(
          groupsB
            .map((g) => ({ id: g.id, name: g.name, creditLimitMinor: g.creditLimitMinor }))
            .sort((a, b) => a.id.localeCompare(b.id)),
        ).toEqual([
          { id: "grp-business", name: "Business Cards", creditLimitMinor: 300_000 },
          { id: "grp-family", name: "Family Cards", creditLimitMinor: 150_000 },
        ]);

        // Group IDs on accounts round-trip
        const card1B = await b.db.accounts.get("card-1");
        expect(card1B?.creditLimitGroupId).toBe("grp-family");
        const card2B = await b.db.accounts.get("card-2");
        expect(card2B?.creditLimitGroupId).toBe("grp-family");
        const card3B = await b.db.accounts.get("card-3");
        expect(card3B?.creditLimitGroupId).toBe("grp-business");

        // Balances preserved (financial neutrality)
        expect(card1B?.balanceMinor).toBe(30_000);
        expect(card2B?.balanceMinor).toBe(20_000);
        expect(card3B?.balanceMinor).toBe(50_000);
      } finally {
        await a.destroy();
        await b.destroy();
      }
    });

    it("rejects duplicate, dangling, inactive, non-card and empty group relationships before writes", async () => {
      const { db: fixture, json } = await seedSource();
      try {
        const group = { id: "group", name: "Shared", deviceId: "test",
          creditLimitMinor: 25_000, createdAt: NOW, updatedAt: NOW };
        const account = { ...JSON.parse(json).accounts[0], id: "group-card", type: "creditCard",
          creditLimitGroupId: group.id };
        const original = JSON.parse(json);
        const invalidConfigurations = [
          { accounts: [account], creditLimitGroups: [] },
          { accounts: [account], creditLimitGroups: [group, group] },
          { accounts: [account, account], creditLimitGroups: [group] },
          { accounts: [{ ...account, type: "bank" }], creditLimitGroups: [group] },
          { accounts: [{ ...account, deletedAt: NOW }], creditLimitGroups: [group] },
          { accounts: [account], creditLimitGroups: [{ ...group, deletedAt: NOW }] },
          { accounts: [], creditLimitGroups: [group] },
          { accounts: [account], creditLimitGroups: [{ ...group, creditLimitMinor: 0.5 }] },
        ];
        const before = await snapshotDatabase(fixture.db);
        let writeStarted = false;
        for (const invalid of invalidConfigurations) {
          const result = await importV2Backup(fixture.db, {
            ...original,
            ...invalid,
            accounts: [...original.accounts, ...invalid.accounts],
          }, { onProgress: () => { writeStarted = true; } });
          expect(result.ok).toBe(false);
          expect(await snapshotDatabase(fixture.db)).toEqual(before);
        }
        expect(writeStarted).toBe(false);
      } finally {
        await fixture.destroy();
      }
    });

    it("legacy V2 backup without creditLimitGroups restores as independent cards", async () => {
      const a = await createTestDatabase();
      const b = await createTestDatabase();
      try {
        const NOW_ = 1_772_000_000_000;
        await a.db.accounts.add({
          id: "card-indep",
          type: "creditCard",
          name: "Independent Card",
          balanceMinor: 30_000,
          creditLimitMinor: 100_000,
          createdAt: NOW_,
          updatedAt: NOW_,
          deviceId: "test",
        });
        await a.db.settings.put({
          id: "app",
          salaryDay: 1,
          salaryDayMode: "first",
          autoLockMinutes: 5,
          biometricLockEnabled: false,
          autoBackupEnabled: false,
          autoBackupHour: 0,
          autopayHour: 0,
          autoEmailFetchEnabled: false,
          autoEmailFetchHour: 0,
          dailyReminderEnabled: false,
          dailyReminderHour: 0,
          dailyReminderMinute: 0,
          gmailSenderTerms: "",
          gmailStatementSenderTerms: "",
          gmailDematSenderTerms: "",
          knownUPIApps: "",
          dashboardSectionOrder: [],
          dashboardHiddenSections: [],
          hideAutoRecurringTransactions: false,
          amountsHidden: false,
          categoryColorPaletteOrder: [],
          timezone: "Asia/Kolkata",
          currency: "INR",
          aiProvider: "none",
          onboardingCompleted: false,
          accountMappings: [],
          paymentMappings: [],
          updatedAt: NOW_,
        });

        const json = await exportV2Backup(a.db, { now: EXPORTED_AT, deviceId: "roundtrip" });
        const payload = JSON.parse(json) as Record<string, unknown>;
        expect(payload.creditLimitGroups).toEqual([]);
        delete payload.creditLimitGroups;

        const result = await importV2Backup(b.db, payload, {
          now: () => NOW_,
          deviceId: "roundtrip",
        });
        expect(result.ok).toBe(true);
        if (!result.ok) return;

        const cardB = await b.db.accounts.get("card-indep");
        expect(cardB?.creditLimitGroupId).toBeUndefined();
        expect(cardB?.balanceMinor).toBe(30_000);
        expect(cardB?.creditLimitMinor).toBe(100_000);
      } finally {
        await a.destroy();
        await b.destroy();
      }
    });
  });
});
