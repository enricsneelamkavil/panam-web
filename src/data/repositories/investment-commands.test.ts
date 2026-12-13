import { describe, expect, it } from "vitest";

import { withTestDatabase } from "@/data/testing/harness";
import { createRepoContext, type RepoContext } from "./run";
import {
  createInvestmentWithSchedule,
  updateInvestmentPreservingPaid,
} from "./investment-commands";
import { investmentsRepository } from "./investments";

import { investment } from "../../domain/testing/factories";

const NOW = 1_772_000_000_000; // ≈ 2026-02-25 Asia/Kolkata
const TODAY = "2026-06-15";

async function seed(ctx: RepoContext): Promise<string> {
  const inv = await investmentsRepository(ctx).create({ ...investment({ id: "inv-1" }) });
  return inv.id;
}

describe("investment-commands — manual valuation routed through history (MD08)", () => {
  it("create-time manual valuation is recorded as history and derives the snapshot", async () => {
    await withTestDatabase(async (db) => {
      const ctx = createRepoContext(db, { now: () => NOW, deviceId: "t" });
      const created = await createInvestmentWithSchedule(
        ctx,
        {
          ...investment({ id: "inv-1" }),
          instrumentType: "stock",
          name: "Reliance",
          amountMinor: 100_000,
          date: "2026-01-01",
          currentValueMinor: 150_000,
          lastValuationDate: "2026-02-01",
        },
        TODAY,
      );
      expect(created.ok).toBe(true);
      if (!created.ok) return;

      const stored = await investmentsRepository(ctx).get(created.value.investment.id);
      expect(stored?.currentValueMinor).toBe(150_000);
      expect(stored?.lastValuationDate).toBe("2026-02-01");
      expect(stored?.valuations).toHaveLength(1);
      expect(stored?.valuations![0]!.confirmed).toBe(true);
      expect(stored?.valuations![0]!.source).toBeUndefined(); // manual: no fabricated provenance
      expect(stored?.valuations![0]!.valuationDate).toBe("2026-02-01");
    });
  });

  it("create-time manual valuation without a date uses today and preserves legacy-style absence", async () => {
    await withTestDatabase(async (db) => {
      const ctx = createRepoContext(db, { now: () => NOW, deviceId: "t" });
      const created = await createInvestmentWithSchedule(
        ctx,
        {
          ...investment({ id: "inv-1" }),
          instrumentType: "stock",
          name: "Reliance",
          amountMinor: 100_000,
          date: "2026-01-01",
          currentValueMinor: 150_000,
        },
        TODAY,
      );
      expect(created.ok).toBe(true);
      if (!created.ok) return;

      const stored = await investmentsRepository(ctx).get(created.value.investment.id);
      expect(stored?.currentValueMinor).toBe(150_000);
      expect(stored?.lastValuationDate).toBe(TODAY);
      expect(stored?.valuations).toHaveLength(1);
    });
  });

  it("manual valuation is not overwritten by older demat evidence", async () => {
    await withTestDatabase(async (db) => {
      const ctx = createRepoContext(db, { now: () => NOW, deviceId: "t" });
      const id = await seed(ctx);

      // Newer manual valuation first.
      await updateInvestmentPreservingPaid(
        ctx,
        id,
        { currentValueMinor: 200_000, lastValuationDate: "2026-03-01" },
        TODAY,
      );
      // Older demat-style evidence must not replace the newer current value.
      await updateInvestmentPreservingPaid(
        ctx,
        id,
        { currentValueMinor: 100_000, lastValuationDate: "2026-01-15" },
        TODAY,
      );

      const stored = await investmentsRepository(ctx).get(id);
      expect(stored?.currentValueMinor).toBe(200_000); // newer manual kept
      expect(stored?.lastValuationDate).toBe("2026-03-01");
      expect(stored?.valuations).toHaveLength(2); // older retained as history
    });
  });

  it("unrelated edit does not append valuation history or alter the snapshot", async () => {
    await withTestDatabase(async (db) => {
      const ctx = createRepoContext(db, { now: () => NOW, deviceId: "t" });
      const id = await seed(ctx);

      await updateInvestmentPreservingPaid(
        ctx,
        id,
        { currentValueMinor: 150_000, lastValuationDate: "2026-02-01" },
        TODAY,
      );
      const before = await investmentsRepository(ctx).get(id);

      // Unrelated edit: rename only, no valuation input.
      await updateInvestmentPreservingPaid(ctx, id, { name: "Renamed" }, TODAY);
      const after = await investmentsRepository(ctx).get(id);

      expect(after?.name).toBe("Renamed");
      expect(after?.currentValueMinor).toBe(before?.currentValueMinor);
      expect(after?.lastValuationDate).toBe(before?.lastValuationDate);
      expect(after?.valuations).toHaveLength(before?.valuations?.length ?? 0); // no new history
    });
  });

  it("unchanged manual value does not create duplicate evidence", async () => {
    await withTestDatabase(async (db) => {
      const ctx = createRepoContext(db, { now: () => NOW, deviceId: "t" });
      const id = await seed(ctx);

      await updateInvestmentPreservingPaid(
        ctx,
        id,
        { currentValueMinor: 150_000, lastValuationDate: "2026-02-01" },
        TODAY,
      );
      await updateInvestmentPreservingPaid(
        ctx,
        id,
        { currentValueMinor: 150_000, lastValuationDate: "2026-02-01" },
        TODAY,
      );

      const stored = await investmentsRepository(ctx).get(id);
      expect(stored?.valuations).toHaveLength(1); // idempotent replay
      expect(stored?.currentValueMinor).toBe(150_000);
    });
  });

  it("M1 identity and M2 acquisition preserved through valuation writes", async () => {
    await withTestDatabase(async (db) => {
      const ctx = createRepoContext(db, { now: () => NOW, deviceId: "t" });
      const id = await seed(ctx);

      await updateInvestmentPreservingPaid(
        ctx,
        id,
        { currentValueMinor: 150_000, lastValuationDate: "2026-02-01" },
        TODAY,
      );
      await updateInvestmentPreservingPaid(ctx, id, { name: "Renamed" }, TODAY);

      const stored = await investmentsRepository(ctx).get(id);
      expect(stored?.id).toBe(id); // M1 identity stable across valuation writes
      expect(stored?.amountMinor).toBe(investment().amountMinor); // M2 acquisition amount untouched
      expect(stored?.priorAmountMinor).toBe(0);
      expect(stored?.acquisition).toBeUndefined();
    });
  });

  it("rejection of an invalid manual valuation leaves history untouched", async () => {
    await withTestDatabase(async (db) => {
      const ctx = createRepoContext(db, { now: () => NOW, deviceId: "t" });
      const id = await seed(ctx);

      const bad = await updateInvestmentPreservingPaid(
        ctx,
        id,
        { currentValueMinor: -500, lastValuationDate: "2026-02-01" },
        TODAY,
      );
      expect(bad.ok).toBe(false);

      const stored = await investmentsRepository(ctx).get(id);
      expect(stored?.currentValueMinor).toBeUndefined();
      expect(stored?.valuations).toBeUndefined();
    });
  });

  it("same-date manual sequence 1200000 → 1300000 → 1200000 keeps both evidence records and the previously accepted value", async () => {
    await withTestDatabase(async (db) => {
      const ctx = createRepoContext(db, { now: () => NOW, deviceId: "t" });
      const id = await seed(ctx);

      await updateInvestmentPreservingPaid(
        ctx,
        id,
        { currentValueMinor: 1_200_000, lastValuationDate: "2026-06-10" },
        TODAY,
      );
      await updateInvestmentPreservingPaid(
        ctx,
        id,
        { currentValueMinor: 1_300_000, lastValuationDate: "2026-06-10" },
        TODAY,
      );
      const afterConflict = await investmentsRepository(ctx).get(id);
      // Conflicting same-date evidence: previously accepted value preserved, no silent pick.
      expect(afterConflict?.currentValueMinor).toBe(1_200_000);
      expect(afterConflict?.valuations).toHaveLength(2);

      // A deliberate re-entry of 1200000 on the same date carries no identity
      // beyond (confirmed, date, amount, absent source): it is an idempotent
      // replay of the first entry, not new evidence — and it must NOT resolve
      // the conflict automatically.
      await updateInvestmentPreservingPaid(
        ctx,
        id,
        { currentValueMinor: 1_200_000, lastValuationDate: "2026-06-10" },
        TODAY,
      );
      const final = await investmentsRepository(ctx).get(id);
      expect(final?.valuations).toHaveLength(2); // both records preserved, no fabricated third
      expect(final?.currentValueMinor).toBe(1_200_000); // previously accepted, not 1300000
      expect(final?.lastValuationDate).toBe("2026-06-10");
      expect(final?.valuations?.map((v) => v.marketValueMinor).sort((a, b) => a - b)).toEqual([
        1_200_000, 1_300_000,
      ]);
    });
  });

  it("unrelated edit resubmitting a legacy prefilled value fabricates no dated evidence", async () => {
    await withTestDatabase(async (db) => {
      const ctx = createRepoContext(db, { now: () => NOW, deviceId: "t" });
      const id = await seed(ctx);
      // Legacy holding: value without a reliable date and without history.
      await investmentsRepository(ctx).update(id, { currentValueMinor: 120_000 });

      // The form always submits the prefilled value; a rename-only edit must
      // not fabricate a dated history entry (no date was entered by the user).
      await updateInvestmentPreservingPaid(ctx, id, { name: "Renamed" }, TODAY);

      const stored = await investmentsRepository(ctx).get(id);
      expect(stored?.name).toBe("Renamed");
      expect(stored?.currentValueMinor).toBe(120_000);
      expect(stored?.lastValuationDate).toBeUndefined(); // never fabricated
      expect(stored?.valuations).toBeUndefined(); // no fabricated evidence
    });
  });
});
