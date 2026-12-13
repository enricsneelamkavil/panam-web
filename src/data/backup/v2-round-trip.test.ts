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
import { importV1Backup, importV2Backup } from "./restore";
import { exportV2Backup } from "./v2";

import { createRepoContext } from "@/data/repositories/run";
import { accountMappingsRepository, paymentMappingsRepository } from "@/data/repositories/account-mappings";
import { accountsRepository } from "@/data/repositories/accounts";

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
});
