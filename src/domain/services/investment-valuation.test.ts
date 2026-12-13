import { describe, expect, it } from "vitest";

import type { Investment, InvestmentValuation } from "../models/entities";
import {
  appendValuation,
  currentValuation,
  makeValuation,
  valuationConflictState,
  valuationSnapshot,
  validateValuation,
} from "./investment-valuation";

import { investment } from "../testing/factories";

function valuation(overrides: {
  readonly id: string;
  readonly source?: string;
  readonly valuationDate: string;
  readonly marketValueMinor: number;
  readonly confirmed?: boolean;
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

function holdingWith(valuations: readonly InvestmentValuation[]): Investment {
  return {
    ...investment({ id: "inv-1" }),
    valuations,
  };
}

describe("currentValuation — MD08 chronological precedence", () => {
  const today = "2026-06-01";

  it("newer confirmed valuation becomes current", () => {
    const inv = holdingWith([
      valuation({ id: "v1", valuationDate: "2026-01-01", marketValueMinor: 100_000 }),
      valuation({ id: "v2", valuationDate: "2026-03-01", marketValueMinor: 150_000 }),
    ]);
    expect(currentValuation(inv, today)?.marketValueMinor).toBe(150_000);
    expect(currentValuation(inv, today)?.id).toBe("v2");
  });

  it("older confirmed valuation is retained as history without replacing newer current", () => {
    const inv = holdingWith([
      valuation({ id: "v1", valuationDate: "2026-01-01", marketValueMinor: 100_000 }),
      valuation({ id: "v2", valuationDate: "2026-05-01", marketValueMinor: 150_000 }),
    ]);
    const current = currentValuation(inv, today)!;
    expect(current.marketValueMinor).toBe(150_000);
    expect(inv.valuations).toHaveLength(2); // older retained
  });

  it("out-of-order historical import still selects latest eligible date", () => {
    const inv = holdingWith([
      valuation({ id: "v1", valuationDate: "2026-05-01", marketValueMinor: 150_000 }),
      valuation({ id: "v2", valuationDate: "2026-01-01", marketValueMinor: 100_000 }),
    ]);
    expect(currentValuation(inv, today)?.marketValueMinor).toBe(150_000);
  });

  it("same-date conflicting evidence is not resolved by import order", () => {
    const inv = holdingWith([
      valuation({ id: "v1", source: "A", valuationDate: "2026-04-01", marketValueMinor: 100_000 }),
      valuation({ id: "v2", source: "B", valuationDate: "2026-04-01", marketValueMinor: 120_000 }),
    ]);
    expect(currentValuation(inv, today)).toBeNull(); // conflict → no silent pick
    // both retained as history
    expect(inv.valuations).toHaveLength(2);
  });

  it("same-date conflicting evidence preserves existing snapshot", () => {
    const inv = {
      ...investment({ id: "inv-1", currentValueMinor: 90_000, lastValuationDate: "2026-03-01" }),
      valuations: [
        valuation({ id: "v1", source: "A", valuationDate: "2026-04-01", marketValueMinor: 100_000 }),
        valuation({ id: "v2", source: "B", valuationDate: "2026-04-01", marketValueMinor: 120_000 }),
      ],
    };
    const snap = valuationSnapshot(inv, today);
    expect(snap.currentValueMinor).toBe(90_000); // legacy preserved, not overwritten
    expect(snap.lastValuationDate).toBe("2026-03-01");
  });

  it("distinct same-date evidence (same date+amount, different source) is kept separate", () => {
    const inv = holdingWith([
      valuation({ id: "v1", source: "A", valuationDate: "2026-04-01", marketValueMinor: 100_000 }),
      valuation({ id: "v2", source: "B", valuationDate: "2026-04-01", marketValueMinor: 100_000 }),
    ]);
    expect(currentValuation(inv, today)?.marketValueMinor).toBe(100_000);
    expect(inv.valuations).toHaveLength(2); // not merged
  });

  it("idempotent source replay does not duplicate evidence", () => {
    const inv = holdingWith([
      valuation({ id: "v1", source: "A", valuationDate: "2026-04-01", marketValueMinor: 100_000 }),
    ]);
    const replay = valuation({ id: "v1-replay", source: "A", valuationDate: "2026-04-01", marketValueMinor: 100_000 });
    const { investment: again, duplicate } = appendValuation(inv, replay);
    expect(duplicate).toBe(true);
    expect(again.valuations).toHaveLength(1); // no duplicate
  });

  it("a confirmed zero valuation is distinct from unknown", () => {
    const inv = holdingWith([
      valuation({ id: "v1", valuationDate: "2026-04-01", marketValueMinor: 0 }),
    ]);
    const current = currentValuation(inv, today);
    expect(current).not.toBeNull();
    expect(current!.marketValueMinor).toBe(0);
    const snap = valuationSnapshot(inv, today);
    expect(snap.currentValueMinor).toBe(0);
  });

  it("no confirmed eligible evidence leaves legacy snapshot unknown", () => {
    const inv = holdingWith([]);
    expect(currentValuation(inv, today)).toBeNull();
    const snap = valuationSnapshot(inv, today);
    expect(snap.currentValueMinor).toBeUndefined();
    expect(snap.lastValuationDate).toBeUndefined();
  });

  it("legacy value without reliable date is preserved (no fabrication)", () => {
    const inv = {
      ...investment({ id: "inv-1", currentValueMinor: 50_000 }),
    };
    const snap = valuationSnapshot(inv, today);
    expect(snap.currentValueMinor).toBe(50_000);
    expect(snap.lastValuationDate).toBeUndefined();
  });

  it("future-dated evidence is not eligible before its date", () => {
    const inv = holdingWith([
      valuation({ id: "v1", valuationDate: "2026-07-01", marketValueMinor: 999_000 }),
      valuation({ id: "v2", valuationDate: "2026-04-01", marketValueMinor: 100_000 }),
    ]);
    expect(currentValuation(inv, "2026-06-01")?.marketValueMinor).toBe(100_000);
    // once eligible, future entry becomes current
    expect(currentValuation(inv, "2026-07-01")?.marketValueMinor).toBe(999_000);
  });

  it("unconfirmed evidence does not become current", () => {
    const inv = holdingWith([
      valuation({ id: "v1", valuationDate: "2026-04-01", marketValueMinor: 500_000, confirmed: false }),
    ]);
    expect(currentValuation(inv, today)).toBeNull();
  });
});

describe("validateValuation — command boundaries", () => {
  it("accepts nonnegative safe-integer paise and a valid local date", () => {
    const ok = validateValuation({ marketValueMinor: 0, valuationDate: "2026-04-01" });
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.marketValueMinor).toBe(0);
  });

  it.each([
    ["negative", -1],
    ["unsafe", Number.MAX_SAFE_INTEGER + 1],
    ["float", 10.5],
    ["string", "100"],
    ["null", null],
    ["undefined", undefined],
  ] as const)("rejects unsafe amount %s", (_label, amount) => {
    const r = validateValuation({ marketValueMinor: amount, valuationDate: "2026-04-01" });
    expect(r.ok).toBe(false);
  });

  it.each([
    "2026-02-30",
    "not-a-date",
    "2026-4-1",
    "",
    null,
    undefined,
  ] as const)("rejects invalid date %s", (date) => {
    const r = validateValuation({ marketValueMinor: 100, valuationDate: date });
    expect(r.ok).toBe(false);
  });
});

describe("appendValuation identity", () => {
  it("distinct evidence with same date+amount but different source is not deduped", () => {
    const inv = holdingWith([
      valuation({ id: "v1", source: "A", valuationDate: "2026-04-01", marketValueMinor: 100_000 }),
    ]);
    const distinct = valuation({ id: "v2", source: "B", valuationDate: "2026-04-01", marketValueMinor: 100_000 });
    const { investment: again, duplicate } = appendValuation(inv, distinct);
    expect(duplicate).toBe(false);
    expect(again.valuations).toHaveLength(2);
  });
});

describe("valuationConflictState — MD15 explicit conflict representation", () => {
  const today = "2026-06-15";

  function holdingWith(
    valuations: readonly InvestmentValuation[],
    conflict: NonNullable<Investment["valuationConflict"]> | undefined,
  ): Investment {
    return {
      ...investment({ id: "inv-1" }),
      valuations,
      ...(conflict ? { valuationConflict: conflict } : {}),
    };
  }

  const conflict = {
    valuationDate: "2026-06-10",
    resolved: true,
    resolvedValuationId: "v1",
    resolvedMarketValueMinor: 1_200_000,
    conflictingAmounts: [1_200_000, 1_300_000] as const,
  };

  it("unambiguous single amount is not a conflict", () => {
    const inv = holdingWith(
      [valuation({ id: "v1", valuationDate: "2026-06-10", marketValueMinor: 1_200_000 })],
      undefined,
    );
    expect(valuationConflictState(inv, today)).toEqual({ kind: "none" });
    expect(currentValuation(inv, today)?.marketValueMinor).toBe(1_200_000);
  });

  it("unresolved same-date conflict is explicitly represented", () => {
    const inv = holdingWith(
      [
        valuation({ id: "v1", valuationDate: "2026-06-10", marketValueMinor: 1_200_000 }),
        valuation({ id: "v2", valuationDate: "2026-06-10", marketValueMinor: 1_300_000 }),
      ],
      { valuationDate: "2026-06-10", resolved: false, conflictingAmounts: [1_200_000, 1_300_000] },
    );
    const state = valuationConflictState(inv, today);
    expect(state.kind).toBe("unresolved");
    if (state.kind === "unresolved") {
      expect(state.valuationDate).toBe("2026-06-10");
      expect(state.conflictingAmounts).toEqual([1_200_000, 1_300_000]);
    }
    expect(currentValuation(inv, today)).toBeNull();
  });

  it("previously accepted value remains available during an unresolved conflict", () => {
    const inv = {
      ...investment({ id: "inv-1", currentValueMinor: 1_200_000, lastValuationDate: "2026-06-01" }),
      valuations: [
        valuation({ id: "v1", valuationDate: "2026-06-10", marketValueMinor: 1_200_000 }),
        valuation({ id: "v2", valuationDate: "2026-06-10", marketValueMinor: 1_300_000 }),
      ],
    };
    const snap = valuationSnapshot(inv, today);
    expect(snap.currentValueMinor).toBe(1_200_000);
    expect(snap.lastValuationDate).toBe("2026-06-01");
    expect(valuationConflictState(inv, today).kind).toBe("unresolved");
  });

  it("a valid explicit resolution selects the chosen evidence", () => {
    const inv = holdingWith(
      [
        valuation({ id: "v1", valuationDate: "2026-06-10", marketValueMinor: 1_200_000 }),
        valuation({ id: "v2", valuationDate: "2026-06-10", marketValueMinor: 1_300_000 }),
      ],
      conflict,
    );
    const state = valuationConflictState(inv, today);
    expect(state.kind).toBe("resolved");
    const current = currentValuation(inv, today);
    expect(current?.marketValueMinor).toBe(1_200_000);
    expect(current?.id).toBe("v1");
    expect(inv.valuations).toHaveLength(2);
  });

  it("an explicit resolution can select the previously accepted amount", () => {
    const inv = holdingWith(
      [
        valuation({ id: "v1", valuationDate: "2026-06-10", marketValueMinor: 1_200_000 }),
        valuation({ id: "v2", valuationDate: "2026-06-10", marketValueMinor: 1_300_000 }),
      ],
      { ...conflict, resolvedMarketValueMinor: 1_200_000 },
    );
    expect(currentValuation(inv, today)?.marketValueMinor).toBe(1_200_000);
  });

  it("replaying the same resolution is idempotent", () => {
    const inv = holdingWith(
      [
        valuation({ id: "v1", valuationDate: "2026-06-10", marketValueMinor: 1_200_000 }),
        valuation({ id: "v2", valuationDate: "2026-06-10", marketValueMinor: 1_300_000 }),
      ],
      conflict,
    );
    const first = currentValuation(inv, today);
    const second = currentValuation(inv, today);
    expect(first).toEqual(second);
    expect(inv.valuations).toHaveLength(2);
  });

  it("new conflicting evidence does not silently inherit an earlier resolution", () => {
    const stale = {
      ...conflict,
      conflictingAmounts: [1_200_000, 1_300_000],
    };
    const inv = holdingWith(
      [
        valuation({ id: "v1", valuationDate: "2026-06-10", marketValueMinor: 1_200_000 }),
        valuation({ id: "v2", valuationDate: "2026-06-10", marketValueMinor: 1_300_000 }),
        valuation({ id: "v3", valuationDate: "2026-06-10", marketValueMinor: 1_400_000 }),
      ],
      stale,
    );
    expect(valuationConflictState(inv, today).kind).toBe("unresolved");
    expect(currentValuation(inv, today)).toBeNull();
    expect(inv.valuations).toHaveLength(3);
  });

  it("an older conflict resolution cannot supersede a newer eligible valuation", () => {
    const inv = holdingWith(
      [
        valuation({ id: "v1", valuationDate: "2026-06-10", marketValueMinor: 1_200_000 }),
        valuation({ id: "v2", valuationDate: "2026-06-10", marketValueMinor: 1_300_000 }),
        valuation({ id: "v3", valuationDate: "2026-06-11", marketValueMinor: 999_000 }),
      ],
      conflict,
    );
    expect(currentValuation(inv, today)?.marketValueMinor).toBe(999_000);
    expect(currentValuation(inv, today)?.id).toBe("v3");
  });

  it("future-date eligibility remains correct", () => {
    const inv = holdingWith(
      [valuation({ id: "v1", valuationDate: "2026-07-01", marketValueMinor: 999_000 })],
      undefined,
    );
    expect(currentValuation(inv, "2026-06-15")).toBeNull();
    expect(currentValuation(inv, "2026-07-01")?.marketValueMinor).toBe(999_000);
  });
});
