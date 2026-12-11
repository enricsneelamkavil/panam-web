import { describe, expect, it } from "vitest";

import {
  absPaise,
  allocate,
  allocateByPercent,
  allocateEqually,
  assertPaise,
  clampPaise,
  formatPaise,
  formatCompactRupees,
  isPaise,
  negatePaise,
  parseRupees,
  sumPaise,
  toRupees,
} from "./money";

describe("paise guards", () => {
  it("accepts only safe integers", () => {
    expect(isPaise(0)).toBe(true);
    expect(isPaise(1)).toBe(true);
    expect(isPaise(1.5)).toBe(false);
    expect(isPaise(Number.MAX_SAFE_INTEGER + 1)).toBe(false);
    expect(() => assertPaise(1.5)).toThrow();
  });

  it("sums, negates, absolutes and clamps", () => {
    expect(sumPaise([100, 200, -50])).toBe(250);
    expect(negatePaise(100)).toBe(-100);
    expect(absPaise(-100)).toBe(100);
    expect(clampPaise(150, 0, 100)).toBe(100);
    expect(clampPaise(-10, 0, 100)).toBe(0);
    expect(toRupees(12_345)).toBe(123.45);
  });

  it("rejects non-paise input to arithmetic helpers", () => {
    expect(() => sumPaise([1.2])).toThrow();
    expect(() => negatePaise(1.2)).toThrow();
    expect(() => absPaise(1.2)).toThrow();
    expect(() => clampPaise(1.2, 0, 1)).toThrow();
    expect(() => toRupees(1.2)).toThrow();
  });
});

describe("parseRupees", () => {
  it("parses positive, negative and prefixed amounts", () => {
    expect(parseRupees("123.45")).toEqual({ ok: true, value: 12_345 });
    expect(parseRupees("1,234.5")).toEqual({ ok: true, value: 123_450 });
    expect(parseRupees("₹ 1,23,456.78")).toEqual({ ok: true, value: 12_345_678 });
    expect(parseRupees("Rs. 10")).toEqual({ ok: true, value: 1_000 });
    expect(parseRupees("INR 10")).toEqual({ ok: true, value: 1_000 });
    expect(parseRupees("-5")).toEqual({ ok: true, value: -500 });
    expect(parseRupees("\u22125")).toEqual({ ok: true, value: -500 });
    expect(parseRupees("+5")).toEqual({ ok: true, value: 500 });
  });

  it("accepts zero only when explicitly signed negative", () => {
    expect(parseRupees("0").ok).toBe(false);
    expect(parseRupees("-0")).toEqual({ ok: true, value: 0 });
  });

  it("rejects empty, malformed, over-precise and badly grouped input", () => {
    for (const value of ["", "abc", "1.234", "1,2,3", "12,34", "1.2.3", "  "]) {
      expect(parseRupees(value).ok).toBe(false);
    }
  });

  it("rejects amounts beyond safe integer paise", () => {
    expect(parseRupees("999999999999999999").ok).toBe(false);
  });
});

describe("formatPaise", () => {
  it("formats with two decimals by default and whole rupees when asked", () => {
    expect(formatPaise(12_345)).toContain("123.45");
    expect(formatPaise(12_345, { wholeOnly: true })).toContain("123");
    expect(formatPaise(12_345, { currencyDisplay: "code" })).toContain("INR");
  });
});

describe("largest-remainder allocation", () => {
  it("allocates positive totals exactly", () => {
    expect(allocate(100, [1, 1, 1])).toEqual([34, 33, 33]);
    expect(allocate(1, [1, 1])).toEqual([1, 0]);
    expect(allocate(0, [1, 2])).toEqual([0, 0]);
  });

  it("allocates negative totals exactly", () => {
    const three = allocate(-100, [1, 1, 1]);
    expect(three.reduce((sum, value) => sum + value, 0)).toBe(-100);
    expect(three.every((value) => value <= 0)).toBe(true);
    const two = allocate(-1, [1, 1]);
    expect(two.reduce((sum, value) => sum + value, 0)).toBe(-1);
    expect(two.every((value) => value <= 0)).toBe(true);
  });

  it("allocates by weights", () => {
    expect(allocate(10_000, [5000, 2500, 2500])).toEqual([5000, 2500, 2500]);
    expect(allocateByPercent(10_000, [5000, 5000])).toEqual([5000, 5000]);
    expect(allocateEqually(10, 4)).toEqual([3, 3, 2, 2]);
  });

  it("rejects impossible inputs", () => {
    expect(() => allocate(10, [])).toThrow();
    expect(() => allocate(10, [-1, 2])).toThrow();
    expect(() => allocate(10, [0, 0])).toThrow();
    expect(() => allocateEqually(10, 0)).toThrow();
  });
});

describe("formatCompactRupees", () => {
  it("converts 1500 paise to ₹15", () => {
    expect(formatCompactRupees(1500)).toBe("₹15");
  });
  it("converts -1500 paise to -₹15", () => {
    expect(formatCompactRupees(-1500)).toBe("-₹15");
  });
  it("converts 0 paise to ₹0", () => {
    expect(formatCompactRupees(0)).toBe("₹0");
  });
  it("converts 150000 paise to ₹1.5K", () => {
    expect(formatCompactRupees(150000)).toBe("₹1.5K");
  });
  it("converts 10000000 paise to ₹1L", () => {
    expect(formatCompactRupees(10000000)).toBe("₹1L");
  });
});
