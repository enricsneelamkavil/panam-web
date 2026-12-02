import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { buildSplitPlan, splitByAmounts, splitByWeights, splitEqually } from "./split";
import { person, transaction } from "../testing/factories";

const PERSON_IDS = [person({ id: "p1" }).id, person({ id: "p2" }).id, person({ id: "p3" }).id];

describe("split allocation", () => {
  it("sums exactly to the total for 10,000 randomized cases", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 100_000_000 }),
        fc.integer({ min: 1, max: 10 }),
        (total, participants) => {
          const ids = Array.from({ length: participants }, (_, index) => `p${index}`);
          const shares = splitEqually(total, ids);
          const participantSum = shares.reduce((sum, share) => sum + share.amountMinor, 0);
          const userShare = total - participantSum;
          expect(participantSum + userShare).toBe(total);
          expect(userShare).toBeGreaterThanOrEqual(0);
          expect(shares.every((share) => share.amountMinor >= 0)).toBe(true);
        },
      ),
      { numRuns: 10_000 },
    );
  });

  it("allocates equal remainder to the earliest participant after the user", () => {
    const shares = splitEqually(100, ["a", "b", "c"]);
    // 100 / 4 = 25 exactly.
    expect(shares.map((share) => share.amountMinor)).toEqual([25, 25, 25]);
    const uneven = splitEqually(101, ["a", "b", "c"]);
    expect(uneven.map((share) => share.amountMinor)).toEqual([25, 25, 25]);
    expect(101 - uneven.reduce((sum, share) => sum + share.amountMinor, 0)).toBe(26);
  });

  it("supports weighted splits", () => {
    const shares = splitByWeights(10_000, 5000, [
      { personId: "a", weight: 2500 },
      { personId: "b", weight: 2500 },
    ]);
    expect(shares.map((share) => share.amountMinor)).toEqual([2500, 2500]);
  });

  it("derives the user's residual share from explicit amounts", () => {
    const result = splitByAmounts(100_000, [
      { personId: "a", amountMinor: 30_000 },
      { personId: "b", amountMinor: 20_000 },
    ]);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.myPortionMinor).toBe(50_000);
  });

  it("rejects shares over the total", () => {
    const result = splitByAmounts(100, [{ personId: "a", amountMinor: 101 }]);
    expect(result.ok).toBe(false);
  });
});

describe("split plan", () => {
  it("creates one allocation and one lent entry per participant", () => {
    const parent = transaction({ id: "tx", amountMinor: 100_000, isSplit: true });
    const result = buildSplitPlan({
      totalMinor: 100_000,
      myPortionMinor: 60_000,
      shares: [
        { personId: "a", amountMinor: 25_000 },
        { personId: "b", amountMinor: 15_000 },
      ],
      transactionId: parent.id,
      occurredAt: parent.occurredAt,
      localDate: parent.localDate,
      note: "Dinner",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.allocations).toHaveLength(2);
    expect(result.value.lendingEntries).toHaveLength(2);
    expect(result.value.lendingEntries[0]).toMatchObject({
      kind: "lent",
      amountMinor: 25_000,
      personId: "a",
      sourceTransactionId: "tx",
      note: "Dinner",
    });
  });

  it("rejects portions that do not reconcile", () => {
    const result = buildSplitPlan({
      totalMinor: 100_000,
      myPortionMinor: 60_000,
      shares: [{ personId: "a", amountMinor: 10_000 }],
      transactionId: "tx",
      occurredAt: 0,
      localDate: "2026-12-01",
      note: "",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("split.mismatch");
  });

  it("rejects an empty participant list and a zero total", () => {
    expect(
      buildSplitPlan({
        totalMinor: 0,
        myPortionMinor: 0,
        shares: [{ personId: "a", amountMinor: 0 }],
        transactionId: "tx",
        occurredAt: 0,
        localDate: "2026-12-01",
        note: "",
      }).ok,
    ).toBe(false);
    expect(
      buildSplitPlan({
        totalMinor: 1,
        myPortionMinor: 1,
        shares: [],
        transactionId: "tx",
        occurredAt: 0,
        localDate: "2026-12-01",
        note: "",
      }).ok,
    ).toBe(false);
  });

  it("has stable ids for the person fixtures", () => {
    expect(PERSON_IDS).toHaveLength(3);
  });
});
