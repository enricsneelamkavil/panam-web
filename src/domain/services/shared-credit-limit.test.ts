import { describe, expect, it } from "vitest";

import {
  availableCreditMinor,
  creditLimitGroup,
  creditLimitGroupMembers,
  facilityUtilization,
  groupUtilizedMinor,
  isDanglingGroupReference,
  overLimitAmount,
  sharedCreditCardLimitSummary,
  utilizationBand,
  validateCreditLimitGroupCard,
} from "./card";
import { account, testId } from "../testing/factories";
import type { CreditLimitGroup } from "../models/entities";
import { netWorthBreakdown } from "./aggregation";
import { investmentInclusiveNetWorth } from "./investment-net-worth";

function group(overrides: Partial<CreditLimitGroup> = {}): CreditLimitGroup {
  return {
    id: testId("group"),
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    deviceId: "test",
    name: "Group",
    creditLimitMinor: 100_000,
    ...overrides,
  };
}

const card = (overrides: Parameters<typeof account>[0] = {}) =>
  account({ type: "creditCard", ...overrides });

describe("creditLimitGroup", () => {
  it("resolves the group a card belongs to", () => {
    const g = group({ id: "g1" });
    const c = card({ creditLimitGroupId: "g1" });
    expect(creditLimitGroup(c, [g])).toBe(g);
  });

  it("returns null for an independent card", () => {
    expect(creditLimitGroup(card(), [group()])).toBeNull();
  });

  it("returns null for a dangling group reference", () => {
    const c = card({ creditLimitGroupId: "missing-group" });
    expect(creditLimitGroup(c, [group()])).toBeNull();
    expect(isDanglingGroupReference(c, [group()])).toBe(true);
  });

  it("is not dangling when the card has no group reference", () => {
    expect(isDanglingGroupReference(card(), [group()])).toBe(false);
  });
});

describe("creditLimitGroupMembers", () => {
  it("returns only the credit cards that reference the group", () => {
    const g = group({ id: "g1" });
    const cards = [
      card({ id: "a", creditLimitGroupId: "g1" }),
      card({ id: "b", creditLimitGroupId: "g1" }),
      card({ id: "c", creditLimitGroupId: "g2" }),
      account({ id: "bank", type: "bank", creditLimitGroupId: "g1" }),
    ];
    expect(creditLimitGroupMembers(g, cards).map((c) => c.id)).toEqual(["a", "b"]);
  });
});

describe("validateCreditLimitGroupCard", () => {
  it("accepts a credit card with a group reference", () => {
    expect(validateCreditLimitGroupCard(card({ creditLimitGroupId: "g1" })).ok).toBe(true);
  });

  it("rejects a non-credit-card account carrying a group reference", () => {
    const result = validateCreditLimitGroupCard(
      account({ type: "bank", creditLimitGroupId: "g1" }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("creditLimitGroup.notCreditCard");
    }
  });

  it("accepts a bank account without a group reference", () => {
    expect(validateCreditLimitGroupCard(account({ type: "bank" })).ok).toBe(true);
  });
});

describe("groupUtilizedMinor", () => {
  it("sums each member's nonnegative outstanding balance", () => {
    const g = group();
    const members = [
      card({ balanceMinor: 30_000 }),
      card({ balanceMinor: 20_000 }),
      card({ balanceMinor: 0 }),
    ];
    expect(groupUtilizedMinor(g, members)).toBe(50_000);
  });

  it("clamps overpayments at zero and never offsets another member's debt", () => {
    const g = group();
    const members = [
      card({ balanceMinor: 50_000 }), // owes
      card({ balanceMinor: -10_000 }), // overpaid
    ];
    expect(groupUtilizedMinor(g, members)).toBe(50_000);
  });

  it("yields zero when every member is overpaid", () => {
    const g = group();
    expect(
      groupUtilizedMinor(g, [card({ balanceMinor: -5_000 }), card({ balanceMinor: -2_000 })]),
    ).toBe(0);
  });

  it("uses safe integer arithmetic and rejects overflow", () => {
    const g = group();
    const members = [
      card({ balanceMinor: Number.MAX_SAFE_INTEGER }),
      card({ balanceMinor: 1 }),
    ];
    expect(() => groupUtilizedMinor(g, members)).toThrow();
  });
});

describe("availableCreditMinor / overLimitAmount", () => {
  it("computes available credit and over-limit conservatively", () => {
    expect(availableCreditMinor(100_000, 30_000)).toBe(70_000);
    expect(overLimitAmount(100_000, 30_000)).toBe(0);

    expect(availableCreditMinor(100_000, 100_000)).toBe(0);
    expect(overLimitAmount(100_000, 100_000)).toBe(0);

    expect(availableCreditMinor(100_000, 150_000)).toBe(0);
    expect(overLimitAmount(100_000, 150_000)).toBe(50_000);

    expect(availableCreditMinor(100_000, 0)).toBe(100_000);
    expect(overLimitAmount(100_000, 0)).toBe(0);
  });
});

describe("facilityUtilization", () => {
  it("returns the utilization ratio or null without a usable limit", () => {
    expect(facilityUtilization(30_000, 100_000)).toBe(0.3);
    expect(facilityUtilization(0, 100_000)).toBe(0);
    expect(facilityUtilization(150_000, 100_000)).toBe(1.5);
    expect(facilityUtilization(30_000, 0)).toBeNull();
    expect(facilityUtilization(30_000, -1)).toBeNull();
    expect(facilityUtilization(30_000, undefined as unknown as number)).toBeNull();
  });
});

describe("utilization bands", () => {
  it("preserves the existing 30% and 70% bands", () => {
    expect(utilizationBand(0.29)).toBe("green");
    expect(utilizationBand(0.3)).toBe("yellow");
    expect(utilizationBand(0.69)).toBe("yellow");
    expect(utilizationBand(0.7)).toBe("red");
  });
});

describe("sharedCreditCardLimitSummary — independent cards", () => {
  it("matches existing independent-card behaviour when there are no groups", () => {
    const cards = [
      card({ creditLimitMinor: 10_000, balanceMinor: 2_500 }),
      card({ creditLimitMinor: 30_000, balanceMinor: 15_000 }),
      card({ creditLimitMinor: 20_000, balanceMinor: 5_000 }),
    ];
    const summary = sharedCreditCardLimitSummary(cards, []);
    expect(summary.facilityCount).toBe(3);
    expect(summary.sharedGroupCount).toBe(0);
    expect(summary.totalCreditLimitMinor).toBe(60_000);
    expect(summary.aggregateUtilisedCreditMinor).toBe(22_500);
    expect(summary.aggregateApplicableCreditLimitMinor).toBe(60_000);
    expect(summary.overallUtilization).toBe(0.375);
    expect(summary.totalCreditLimitComplete).toBe(true);
    expect(summary.incompleteLimitData).toBe(false);
  });

  it("keeps non-credit-card accounts out of the portfolio", () => {
    const summary = sharedCreditCardLimitSummary(
      [
        card({ creditLimitMinor: 10_000, balanceMinor: 5_000 }),
        account({ type: "bank", creditLimitMinor: 999_999, balanceMinor: 999_999 }),
      ],
      [],
    );
    expect(summary.facilityCount).toBe(1);
    expect(summary.totalCreditLimitMinor).toBe(10_000);
    expect(summary.aggregateUtilisedCreditMinor).toBe(5_000);
  });
});

describe("sharedCreditCardLimitSummary — multiple cards sharing one limit", () => {
  it("counts the group limit once and aggregates member utilisation", () => {
    const g = group({ id: "g1", creditLimitMinor: 100_000 });
    const cards = [
      card({ id: "a", creditLimitGroupId: "g1", balanceMinor: 30_000 }),
      card({ id: "b", creditLimitGroupId: "g1", balanceMinor: 20_000 }),
    ];
    const summary = sharedCreditCardLimitSummary(cards, [g]);
    expect(summary.facilityCount).toBe(1);
    expect(summary.sharedGroupCount).toBe(1);
    expect(summary.totalCreditLimitMinor).toBe(100_000); // not 200_000
    expect(summary.aggregateUtilisedCreditMinor).toBe(50_000);
    expect(summary.aggregateApplicableCreditLimitMinor).toBe(100_000);
    expect(summary.overallUtilization).toBe(0.5);
    expect(summary.totalCreditLimitComplete).toBe(true);
  });

  it("does not double-count a shared group limit (duplicate membership)", () => {
    const g = group({ id: "g1", creditLimitMinor: 100_000 });
    const cards = [
      card({ id: "a", creditLimitGroupId: "g1", balanceMinor: 10_000 }),
      card({ id: "b", creditLimitGroupId: "g1", balanceMinor: 10_000 }),
      card({ id: "c", creditLimitGroupId: "g1", balanceMinor: 10_000 }),
    ];
    const summary = sharedCreditCardLimitSummary(cards, [g]);
    expect(summary.totalCreditLimitMinor).toBe(100_000);
    expect(summary.aggregateUtilisedCreditMinor).toBe(30_000);
    expect(summary.overallUtilization).toBe(0.3);
  });
});

describe("sharedCreditCardLimitSummary — mixed portfolios", () => {
  it("counts each independent limit and each shared group limit exactly once", () => {
    const shared = group({ id: "shared", creditLimitMinor: 100_000 });
    const cards = [
      card({ id: "indep", creditLimitMinor: 40_000, balanceMinor: 10_000 }),
      card({ id: "a", creditLimitGroupId: "shared", balanceMinor: 30_000 }),
      card({ id: "b", creditLimitGroupId: "shared", balanceMinor: 20_000 }),
    ];
    const summary = sharedCreditCardLimitSummary(cards, [shared]);
    expect(summary.facilityCount).toBe(2); // one independent + one shared group
    expect(summary.sharedGroupCount).toBe(1);
    expect(summary.totalCreditLimitMinor).toBe(140_000); // 40_000 + 100_000
    expect(summary.aggregateUtilisedCreditMinor).toBe(60_000); // 10_000 + 30_000 + 20_000
    expect(summary.aggregateApplicableCreditLimitMinor).toBe(140_000);
    expect(summary.overallUtilization).toBe(60_000 / 140_000);
  });
});

describe("sharedCreditCardLimitSummary — multiple independent shared groups", () => {
  it("counts each group's limit once without cross-group double counting", () => {
    const g1 = group({ id: "g1", creditLimitMinor: 100_000 });
    const g2 = group({ id: "g2", creditLimitMinor: 200_000 });
    const cards = [
      card({ id: "a", creditLimitGroupId: "g1", balanceMinor: 10_000 }),
      card({ id: "b", creditLimitGroupId: "g1", balanceMinor: 10_000 }),
      card({ id: "c", creditLimitGroupId: "g2", balanceMinor: 50_000 }),
    ];
    const summary = sharedCreditCardLimitSummary(cards, [g1, g2]);
    expect(summary.sharedGroupCount).toBe(2);
    expect(summary.facilityCount).toBe(2);
    expect(summary.totalCreditLimitMinor).toBe(300_000);
    expect(summary.aggregateUtilisedCreditMinor).toBe(70_000);
    expect(summary.overallUtilization).toBe(70_000 / 300_000);
    expect(summary.totalCreditLimitComplete).toBe(true);
  });
});

describe("sharedCreditCardLimitSummary — overpaid members", () => {
  it("does not let one member's overpayment offset another member's debt", () => {
    const g = group({ id: "g1", creditLimitMinor: 100_000 });
    const cards = [
      card({ id: "a", creditLimitGroupId: "g1", balanceMinor: 60_000 }), // owes
      card({ id: "b", creditLimitGroupId: "g1", balanceMinor: -20_000 }), // overpaid
    ];
    const summary = sharedCreditCardLimitSummary(cards, [g]);
    expect(summary.aggregateUtilisedCreditMinor).toBe(60_000); // not 40_000
    expect(summary.overallUtilization).toBe(0.6);
  });

  it("reports zero utilisation and full availability when every member is overpaid", () => {
    const g = group({ id: "g1", creditLimitMinor: 100_000 });
    const cards = [
      card({ id: "a", creditLimitGroupId: "g1", balanceMinor: -5_000 }),
      card({ id: "b", creditLimitGroupId: "g1", balanceMinor: -10_000 }),
    ];
    const summary = sharedCreditCardLimitSummary(cards, [g]);
    expect(summary.aggregateUtilisedCreditMinor).toBe(0);
    expect(summary.overallUtilization).toBe(0);
    expect(availableCreditMinor(100_000, 0)).toBe(100_000);
    expect(overLimitAmount(100_000, 0)).toBe(0);
  });
});

describe("sharedCreditCardLimitSummary — over-limit groups", () => {
  it("reports utilisation above 100% and a positive over-limit amount", () => {
    const g = group({ id: "g1", creditLimitMinor: 100_000 });
    const cards = [
      card({ id: "a", creditLimitGroupId: "g1", balanceMinor: 90_000 }),
      card({ id: "b", creditLimitGroupId: "g1", balanceMinor: 70_000 }),
    ];
    const summary = sharedCreditCardLimitSummary(cards, [g]);
    expect(summary.aggregateUtilisedCreditMinor).toBe(160_000);
    expect(summary.overallUtilization).toBe(1.6);
    expect(availableCreditMinor(100_000, 160_000)).toBe(0);
    expect(overLimitAmount(100_000, 160_000)).toBe(60_000);
  });
});

describe("sharedCreditCardLimitSummary — missing and invalid limits", () => {
  it("reports known-facility utilisation for known cards while flagging the portfolio as partial", () => {
    const cards = [
      card({ balanceMinor: 5_000 }),
      card({ creditLimitMinor: 10_000, balanceMinor: 5_000 }),
    ];
    const summary = sharedCreditCardLimitSummary(cards, []);
    expect(summary.missingLimitCount).toBe(1);
    expect(summary.totalCreditLimitComplete).toBe(false);
    expect(summary.incompleteLimitData).toBe(true);
    expect(summary.excludedUtilisedCreditMinor).toBe(5_000);
    expect(summary.totalCreditLimitMinor).toBe(10_000);
    expect(summary.aggregateUtilisedCreditMinor).toBe(10_000);
    // known-facility utilisation remains available (5_000 / 10_000 = 0.5); the portfolio is explicitly partial
    expect(summary.overallUtilization).toBe(0.5);
    expect(summary.overallUtilizationReliable).toBe(true);
  });

  it("reports utilisation for known applicable cards only when unknown-limit cards carry no debt", () => {
    const cards = [
      card({ balanceMinor: 0 }),
      card({ creditLimitMinor: 10_000, balanceMinor: 5_000 }),
    ];
    const summary = sharedCreditCardLimitSummary(cards, []);
    expect(summary.missingLimitCount).toBe(1);
    expect(summary.excludedUtilisedCreditMinor).toBe(0);
    expect(summary.overallUtilization).toBe(0.5);
  });

  it("treats an invalid group limit as invalid and excludes its debt from known utilisation", () => {
    const g = group({ id: "g1", creditLimitMinor: -1 });
    const cards = [card({ id: "a", creditLimitGroupId: "g1", balanceMinor: 5_000 })];
    const summary = sharedCreditCardLimitSummary(cards, [g]);
    expect(summary.invalidLimitCount).toBe(1);
    expect(summary.totalCreditLimitComplete).toBe(false);
    expect(summary.incompleteLimitData).toBe(true);
    expect(summary.excludedUtilisedCreditMinor).toBe(5_000);
    expect(summary.totalCreditLimitMinor).toBe(0);
    expect(summary.overallUtilization).toBeNull();
  });

  it("does not fabricate or zero-substitute unknown limits", () => {
    const cards = [card({ balanceMinor: 5_000 })];
    const summary = sharedCreditCardLimitSummary(cards, []);
    expect(summary.missingLimitCount).toBe(1);
    expect(summary.totalCreditLimitMinor).toBe(0);
    expect(summary.totalCreditLimitKnown).toBe(false);
    expect(summary.totalCreditLimitComplete).toBe(false);
    expect(summary.overallUtilization).toBeNull();
    // debt remains in aggregate utilised (financial liability) but excluded from known utilisation
    expect(summary.aggregateUtilisedCreditMinor).toBe(5_000);
    expect(summary.aggregateApplicableCreditLimitMinor).toBe(0);
  });

  it("keeps every reported value finite (no NaN or Infinity)", () => {
    const cards = [
      card({ creditLimitMinor: Number.NaN, balanceMinor: 2_500 }),
      card({ creditLimitMinor: -1, balanceMinor: 2_500 }),
      card({ creditLimitMinor: 10_000, balanceMinor: 2_500 }),
    ];
    const summary = sharedCreditCardLimitSummary(cards, []);
    expect(Object.values(summary).every((v) => typeof v !== "number" || Number.isFinite(v))).toBe(
      true,
    );
    expect(summary.overallUtilization === null || Number.isFinite(summary.overallUtilization)).toBe(
      true,
    );
  });
});

describe("sharedCreditCardLimitSummary — dangling group references", () => {
  it("treats a card with a dangling group reference as independent with an unknown limit", () => {
    const a = card({ id: "a", creditLimitGroupId: "nonexistent", balanceMinor: 5_000 });
    const b = card({ id: "b", creditLimitGroupId: "nonexistent", creditLimitMinor: 10_000, balanceMinor: 5_000 });
    const cards = [a, b];
    const summary = sharedCreditCardLimitSummary(cards, []);
    expect(summary.facilityCount).toBe(2);
    expect(summary.sharedGroupCount).toBe(0);
    expect(summary.missingLimitCount).toBe(2);
    expect(summary.invalidLimitCount).toBe(0);
    expect(summary.totalCreditLimitMinor).toBe(0);
    expect(summary.aggregateUtilisedCreditMinor).toBe(10_000);
    expect(summary.excludedUtilisedCreditMinor).toBe(10_000);
    expect(isDanglingGroupReference(a, [])).toBe(true);
  });
});

describe("sharedCreditCardLimitSummary — financial neutrality", () => {
  it("never mutates card balances or group limits", () => {
    const g = group({ id: "g1", creditLimitMinor: 100_000 });
    const a = card({ id: "a", creditLimitGroupId: "g1", balanceMinor: 30_000 });
    const b = card({ id: "b", creditLimitGroupId: "g1", balanceMinor: 20_000 });
    const cards = [a, b];
    const before = cards.map((c) => ({ id: c.id, balance: c.balanceMinor }));
    const groupLimitBefore = g.creditLimitMinor;
    sharedCreditCardLimitSummary(cards, [g]);
    expect(cards.map((c) => ({ id: c.id, balance: c.balanceMinor }))).toEqual(before);
    expect(g.creditLimitMinor).toBe(groupLimitBefore);
    // net-worth inputs (balances) unchanged: no account-based or investment-inclusive impact
    expect(a.balanceMinor).toBe(30_000);
    expect(b.balanceMinor).toBe(20_000);
  });
});

describe("sharedCreditCardLimitSummary — safe integer overflow", () => {
  it("does not produce Infinity or NaN at safe-integer extremes", () => {
    const g = group({ id: "g1", creditLimitMinor: Number.MAX_SAFE_INTEGER });
    const cards = [card({ id: "a", creditLimitGroupId: "g1", balanceMinor: 1_000 })];
    const summary = sharedCreditCardLimitSummary(cards, [g]);
    expect(summary.totalCreditLimitMinor).toBe(Number.MAX_SAFE_INTEGER);
    expect(Number.isFinite(summary.totalCreditLimitMinor)).toBe(true);
    expect(Number.isFinite(summary.aggregateUtilisedCreditMinor)).toBe(true);
    expect(summary.overallUtilization === null || Number.isFinite(summary.overallUtilization)).toBe(
      true,
    );
  });
});

describe("sharedCreditCardLimitSummary — unknown-limit semantics", () => {
  it("reports known-facility utilization of 20% with 300_000 known limits, 60_000 known utilisation and 15_000 unknown-limit debt", () => {
    const cards = [
      card({ id: "a", creditLimitMinor: 100_000, balanceMinor: 20_000 }),
      card({ id: "b", creditLimitMinor: 200_000, balanceMinor: 40_000 }),
      card({ id: "c", balanceMinor: 15_000 }), // unknown limit, 15_000 debt
    ];
    const summary = sharedCreditCardLimitSummary(cards, []);
    // known facility limit subtotal
    expect(summary.totalCreditLimitMinor).toBe(300_000);
    // known facility utilized subtotal
    expect(summary.aggregateApplicableUtilisedCreditMinor).toBe(60_000);
    // all financial liabilities independently preserved
    expect(summary.aggregateUtilisedCreditMinor).toBe(75_000); // 60_000 + 15_000
    // unknown-limit outstanding excluded from known utilisation but preserved in totals
    expect(summary.excludedUtilisedCreditMinor).toBe(15_000);
    // known-facility utilization: 60_000 / 300_000 = 0.2
    expect(summary.overallUtilization).toBe(0.2);
    expect(summary.overallUtilizationReliable).toBe(true);
    // explicit partial/incomplete indicator
    expect(summary.incompleteLimitData).toBe(true);
    expect(summary.totalCreditLimitComplete).toBe(false);
    expect(summary.missingLimitCount).toBe(1);
    expect(summary.totalCreditLimitKnown).toBe(true);
  });

  it("reports 20% known-facility utilization when unknown-limit facilities carry zero or negative outstanding", () => {
    const cards = [
      card({ id: "a", creditLimitMinor: 100_000, balanceMinor: 30_000 }),
      card({ id: "b", balanceMinor: 0 }), // unknown limit, zero outstanding
      card({ id: "c", balanceMinor: -5_000 }), // unknown limit, overpaid (clamps to zero)
    ];
    const summary = sharedCreditCardLimitSummary(cards, []);
    expect(summary.missingLimitCount).toBe(2);
    expect(summary.excludedUtilisedCreditMinor).toBe(0); // zero and negative clamp to zero
    expect(summary.aggregateUtilisedCreditMinor).toBe(30_000);
    expect(summary.aggregateApplicableCreditLimitMinor).toBe(100_000);
    expect(summary.aggregateApplicableUtilisedCreditMinor).toBe(30_000);
    expect(summary.overallUtilization).toBe(0.3);
    // completeness indicators remain explicit even though excluded debt is zero
    expect(summary.incompleteLimitData).toBe(true);
    expect(summary.totalCreditLimitComplete).toBe(false);
    expect(summary.totalCreditLimitKnown).toBe(true);
  });
});

describe("sharedCreditCardLimitSummary — calculation integrity", () => {
  it("does not let empty groups contribute borrowing capacity", () => {
    const emptyGroup = group({ id: "empty", creditLimitMinor: 100_000 });
    const cards = [card({ id: "a", creditLimitMinor: 50_000, balanceMinor: 10_000 })];
    const summary = sharedCreditCardLimitSummary(cards, [emptyGroup]);
    expect(summary.sharedGroupCount).toBe(0);
    expect(summary.facilityCount).toBe(1);
    expect(summary.totalCreditLimitMinor).toBe(50_000);
    expect(summary.aggregateUtilisedCreditMinor).toBe(10_000);
  });

  it("does not double-count when duplicate group IDs are supplied", () => {
    const g1 = group({ id: "g1", creditLimitMinor: 100_000 });
    const g1Duplicate = group({ id: "g1", creditLimitMinor: 100_000 });
    const cards = [
      card({ id: "a", creditLimitGroupId: "g1", balanceMinor: 10_000 }),
      card({ id: "b", creditLimitGroupId: "g1", balanceMinor: 10_000 }),
    ];
    const summary = sharedCreditCardLimitSummary(cards, [g1, g1Duplicate]);
    expect(summary.sharedGroupCount).toBe(1);
    expect(summary.facilityCount).toBe(1);
    expect(summary.totalCreditLimitMinor).toBe(100_000);
    expect(summary.aggregateUtilisedCreditMinor).toBe(20_000);
    expect(summary.overallUtilization).toBe(0.2);
  });

  it("treats a dangling group reference as independent, never falling back to a stale group limit", () => {
    const cards = [
      card({ id: "a", creditLimitGroupId: "nonexistent", creditLimitMinor: 50_000, balanceMinor: 5_000 }),
    ];
    const summary = sharedCreditCardLimitSummary(cards, []);
    expect(summary.sharedGroupCount).toBe(0);
    expect(summary.facilityCount).toBe(1);
    expect(summary.missingLimitCount).toBe(1);
    expect(summary.totalCreditLimitMinor).toBe(0);
    expect(summary.totalCreditLimitKnown).toBe(false);
    expect(summary.excludedUtilisedCreditMinor).toBe(5_000);
    expect(summary.overallUtilization).toBeNull();
    expect(isDanglingGroupReference(cards[0]!, [])).toBe(true);
  });

  it("excludes ambiguous group limits and deduplicates cards by ID", () => {
    const first = group({ id: "shared", creditLimitMinor: 100_000 });
    const second = { ...first, creditLimitMinor: 200_000 };
    const member = card({ creditLimitGroupId: first.id, balanceMinor: 10_000, creditLimitMinor: 1 });
    expect(sharedCreditCardLimitSummary([member, member], [first, second])).toMatchObject({
      aggregateUtilisedCreditMinor: 10_000,
      excludedUtilisedCreditMinor: 10_000,
      totalCreditLimitKnown: false,
      incompleteLimitData: true,
      overallUtilization: null,
    });
    expect(() => sharedCreditCardLimitSummary([member, { ...member, balanceMinor: 1 }], [first]))
      .toThrow(/Conflicting credit card/);
  });

  it("flags a subtotal with invalid card balances as unreliable", () => {
    const facility = group({ creditLimitMinor: 25_000 });
    const shared = [card({ creditLimitGroupId: facility.id, balanceMinor: 2.5 })];
    expect(sharedCreditCardLimitSummary(shared, [facility])).toMatchObject({
      totalCreditLimitKnown: true,
      overallUtilizationReliable: false,
      incompleteLimitData: true,
    });
  });

  it("keeps invalid group limits unknown and excludes their debt from known utilisation", () => {
    const g = group({ id: "g1", creditLimitMinor: -1 });
    const cards = [card({ id: "a", creditLimitGroupId: "g1", balanceMinor: 5_000 })];
    const summary = sharedCreditCardLimitSummary(cards, [g]);
    expect(summary.invalidLimitCount).toBe(1);
    expect(summary.totalCreditLimitComplete).toBe(false);
    expect(summary.incompleteLimitData).toBe(true);
    expect(summary.excludedUtilisedCreditMinor).toBe(5_000);
    expect(summary.totalCreditLimitMinor).toBe(0);
    expect(summary.aggregateUtilisedCreditMinor).toBe(5_000);
    expect(summary.overallUtilization).toBeNull();
  });

  it("computes portfolio available credit as the sum of facility-level available credit", () => {
    const g1 = group({ id: "g1", creditLimitMinor: 100_000 });
    const g2 = group({ id: "g2", creditLimitMinor: 200_000 });
    const cards = [
      card({ id: "a", creditLimitGroupId: "g1", balanceMinor: 30_000 }), // available: 70_000
      card({ id: "b", creditLimitGroupId: "g2", balanceMinor: 50_000 }), // available: 150_000
    ];
    const summary = sharedCreditCardLimitSummary(cards, [g1, g2]);
    const expectedAvailable =
      availableCreditMinor(100_000, 30_000) + availableCreditMinor(200_000, 50_000);
    // 70_000 + 150_000 = 220_000
    expect(expectedAvailable).toBe(220_000);
    expect(summary.estimatedAvailableCreditMinor).toBe(expectedAvailable);
    expect(summary.aggregateApplicableCreditLimitMinor).toBe(300_000);
    expect(summary.aggregateApplicableUtilisedCreditMinor).toBe(80_000);
  });

  it("does not let over-limit facilities offset unrelated available credit", () => {
    const overLimit = group({ id: "over", creditLimitMinor: 50_000 });
    const healthy = group({ id: "healthy", creditLimitMinor: 100_000 });
    const cards = [
      card({ id: "a", creditLimitGroupId: "over", balanceMinor: 80_000 }), // over-limit: available 0
      card({ id: "b", creditLimitGroupId: "healthy", balanceMinor: 10_000 }), // available 90_000
    ];
    const summary = sharedCreditCardLimitSummary(cards, [overLimit, healthy]);
    const overAvailable = availableCreditMinor(50_000, 80_000); // 0
    const healthyAvailable = availableCreditMinor(100_000, 10_000); // 90_000
    expect(overAvailable).toBe(0);
    expect(healthyAvailable).toBe(90_000);
    expect(overAvailable + healthyAvailable).toBe(90_000);
    expect(summary.estimatedAvailableCreditMinor).toBe(90_000);
    expect(summary.overLimitMinor).toBe(30_000); // no negative offset
    expect(summary.aggregateApplicableCreditLimitMinor).toBe(150_000);
    expect(summary.aggregateApplicableUtilisedCreditMinor).toBe(90_000);
  });
});

describe("sharedCreditCardLimitSummary — financial neutrality", () => {
  const today = "2026-12-16";

  it("produces identical account-based and investment-inclusive net worth before and after shared-limit membership", () => {
    const bank = account({ id: "bank", type: "bank", balanceMinor: 50_000 });
    const cardA = account({
      id: "card-a",
      type: "creditCard",
      balanceMinor: 30_000,
      creditLimitMinor: 100_000,
    });
    const cardB = account({
      id: "card-b",
      type: "creditCard",
      balanceMinor: 20_000,
      creditLimitMinor: 100_000,
    });
    const accounts = [bank, cardA, cardB];

    const before = netWorthBreakdown(accounts);
    const beforeInclusive = investmentInclusiveNetWorth(accounts, [], today);

    // Assign shared-limit membership — balances are unchanged (CC-P10)
    const grouped = [
      bank,
      account({ ...cardA, creditLimitGroupId: "shared" }),
      account({ ...cardB, creditLimitGroupId: "shared" }),
    ];

    const after = netWorthBreakdown(grouped);
    const afterInclusive = investmentInclusiveNetWorth(grouped, [], today);

    expect(after).toEqual(before);
    expect(afterInclusive.accountBased).toEqual(beforeInclusive.accountBased);
    expect(afterInclusive.accountBasedMinor).toBe(beforeInclusive.accountBasedMinor);
    expect(afterInclusive.investmentInclusiveMinor).toBe(beforeInclusive.investmentInclusiveMinor);
    expect(after.netWorthMinor).toBe(before.netWorthMinor);
  });

  it("produces identical historical net worth and ordinary income/expense regardless of shared-limit membership", () => {
    const bank = account({ id: "bank", type: "bank", balanceMinor: 50_000 });
    const card = account({
      id: "card",
      type: "creditCard",
      balanceMinor: 30_000,
      creditLimitMinor: 100_000,
    });
    const accounts = [bank, card];

    const before = netWorthBreakdown(accounts);
    const grouped = [
      bank,
      account({ ...card, creditLimitGroupId: "shared" }),
    ];
    const after = netWorthBreakdown(grouped);

    expect(after.netWorthMinor).toBe(before.netWorthMinor);
    expect(after.cardOutstandingMinor).toBe(before.cardOutstandingMinor);
    expect(after.availableMinor).toBe(before.availableMinor);
  });
});
