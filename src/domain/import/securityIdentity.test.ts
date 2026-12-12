import { describe, expect, it } from "vitest";

import { normalizeIsin, normalizeSymbol } from "./securityIdentity";

describe("normalizeIsin", () => {
  it("accepts a valid ISIN and canonicalizes to uppercase", () => {
    expect(normalizeIsin("ine009a01029")).toBe("INE009A01029");
    expect(normalizeIsin("INE009A01029")).toBe("INE009A01029");
    expect(normalizeIsin("  INE009A01029  ")).toBe("INE009A01029");
  });

  it("rejects missing / unknown identifiers (never fabricates)", () => {
    expect(normalizeIsin("")).toBeNull();
    expect(normalizeIsin("   ")).toBeNull();
    expect(normalizeIsin("not-an-isin")).toBeNull();
  });

  it("rejects wrong length", () => {
    expect(normalizeIsin("INE009A0102")).toBeNull(); // 11 chars
    expect(normalizeIsin("INE009A010213")).toBeNull(); // 13 chars
  });

  it("rejects non-alphanumeric", () => {
    expect(normalizeIsin("INE-009A01021")).toBeNull();
    expect(normalizeIsin("INE 009A01021")).toBeNull();
  });

  it("rejects invalid Luhn check digit", () => {
    // INE009A01029 is valid; change the last digit → invalid.
    expect(normalizeIsin("INE009A01020")).toBeNull();
    expect(normalizeIsin("INE009A01021")).toBeNull();
  });
});

describe("normalizeSymbol", () => {
  it("accepts and canonicalizes a symbol to uppercase", () => {
    expect(normalizeSymbol("reliance")).toBe("RELIANCE");
    expect(normalizeSymbol("  RELIANCE  ")).toBe("RELIANCE");
  });

  it("rejects empty / whitespace-only symbols", () => {
    expect(normalizeSymbol("")).toBeNull();
    expect(normalizeSymbol("   ")).toBeNull();
  });

  it("rejects symbols containing whitespace", () => {
    expect(normalizeSymbol("REL IANCE")).toBeNull();
    expect(normalizeSymbol("REL\tIANCE")).toBeNull();
  });
});
