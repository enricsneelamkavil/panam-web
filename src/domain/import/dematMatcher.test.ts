import { describe, expect, it } from "vitest";

import type { Investment } from "@/domain/models/entities";
import { investment } from "@/domain/testing/factories";
import { matchDematInvestment } from "./dematMatcher";

const holding = (overrides: Partial<Investment> = {}): Investment =>
  investment({ ...overrides });

describe("matchDematInvestment — M1 security identity", () => {
  it("prefers a valid exact ISIN over name similarity", () => {
    const investments = [
      holding({ id: "a", name: "Alpha Fund", isin: "INE009A01029" }),
      holding({ id: "b", name: "Alpha Growth" }),
    ];
    const match = matchDematInvestment("Alpha Growth", investments, { isin: "INE009A01029" });
    expect(match.investment?.id).toBe("a");
    expect(match.similarity).toBe(1);
    expect(match.explicitConfirmationRequired).toBe(true);
  });

  it("treats an ISIN matching nothing as ambiguous — does not fall back to name", () => {
    const investments = [holding({ id: "a", name: "Alpha Fund", isin: "INE009A01029" })];
    const match = matchDematInvestment("Alpha Fund", investments, { isin: "INE999A01021" });
    expect(match.investment).toBeNull();
    expect(match.similarity).toBe(0);
    expect(match.explicitConfirmationRequired).toBe(true);
  });

  it("treats a checksum-invalid ISIN as invalid evidence — ambiguous even against an identical name", () => {
    // "INE009A01021" is well-formed but fails the Luhn mod-10 check digit;
    // even though the name matches holding "a" exactly, invalid evidence must
    // require explicit review rather than silently succeed via name fallback.
    const investments = [holding({ id: "a", name: "Alpha Fund", isin: "INE009A01029" })];
    const match = matchDematInvestment("Alpha Fund", investments, { isin: "INE009A01021" });
    expect(match.investment).toBeNull();
    expect(match.similarity).toBe(0);
    expect(match.explicitConfirmationRequired).toBe(true);
  });

  it("treats an ISIN matching multiple holdings as ambiguous (no owner-wide ISIN uniqueness)", () => {
    const investments = [
      holding({ id: "a", name: "Alpha Fund", accountId: "acc1", isin: "INE009A01029" }),
      holding({ id: "b", name: "Alpha Fund", accountId: "acc2", isin: "INE009A01029" }),
    ];
    const match = matchDematInvestment("Alpha Fund", investments, { isin: "INE009A01029" });
    expect(match.investment).toBeNull();
    expect(match.similarity).toBe(0);
  });

  it("considers account context when available (same ISIN in multiple accounts)", () => {
    const investments = [
      holding({ id: "a", name: "Alpha Fund", accountId: "acc1", isin: "INE009A01029" }),
      holding({ id: "b", name: "Alpha Fund", accountId: "acc2", isin: "INE009A01029" }),
    ];
    const match = matchDematInvestment("Alpha Fund", investments, {
      isin: "INE009A01029",
      accountId: "acc1",
    });
    expect(match.investment?.id).toBe("a");
  });

  it("preserves existing name-based behavior when no identifier is available", () => {
    const investments = [
      holding({ id: "a", name: "Alpha Fund" }),
      holding({ id: "b", name: "Beta Fund" }),
    ];
    const match = matchDematInvestment("Alpha Fund", investments);
    expect(match.investment?.id).toBe("a");
    expect(match.similarity).toBe(1);
  });

  it("preserves name-based candidate when no reliable identifier available", () => {
    const investments = [holding({ id: "a", name: "Alpha Fund Growth" })];
    const match = matchDematInvestment("Alpha Fund", investments);
    // "Alpha Fund" is a substring of "Alpha Fund Growth"; similar returns true but names are not identical
    expect(match.investment?.id).toBe("a");
    expect(match.similarity).toBe(0.5);
    expect(match.explicitConfirmationRequired).toBe(true);
  });

  it("honors explicit confirmed investment id", () => {
    const investments = [holding({ id: "a", name: "Old Name" })];
    const match = matchDematInvestment("Totally Different", investments, {
      explicitInvestmentId: "a",
    });
    expect(match.investment?.id).toBe("a");
    expect(match.similarity).toBe(1);
  });

  it("returns null for an unknown explicit id", () => {
    const match = matchDematInvestment("Alpha Fund", [], { explicitInvestmentId: "missing" });
    expect(match.investment).toBeNull();
    expect(match.similarity).toBe(0);
  });

  it("explicit selection cannot bypass known incompatible account context", () => {
    const investments = [holding({ id: "a", name: "Old Name", accountId: "acc1" })];
    const match = matchDematInvestment("Totally Different", investments, {
      explicitInvestmentId: "a",
      accountId: "acc2",
    });
    expect(match.investment).toBeNull();
    expect(match.explicitConfirmationRequired).toBe(true);
  });

  it("explicit selection is honored when account context is compatible or unknown", () => {
    const investments = [
      holding({ id: "a", name: "Old Name", accountId: "acc1" }),
      holding({ id: "b", name: "Old Name" }),
    ];
    const compatible = matchDematInvestment("Totally Different", investments, {
      explicitInvestmentId: "a",
      accountId: "acc1",
    });
    expect(compatible.investment?.id).toBe("a");
    const noContext = matchDematInvestment("Totally Different", investments, {
      explicitInvestmentId: "b",
    });
    expect(noContext.investment?.id).toBe("b");
  });
});
