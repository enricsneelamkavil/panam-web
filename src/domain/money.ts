/**
 * Money primitives — `09` §7.1 and roadmap Phase 1 `domain/money`.
 *
 * Every amount is an integer number of paise. No binary floating point is used
 * for arithmetic: parsing, allocation and sums are integer/BigInt operations.
 * Floating point appears only in display formatting, after division by 100.
 */

import { invariant } from "@/lib/assert";
import { err, ok, validationError, type Result } from "@/lib/result";

/** Integer minor units (paise). */
export type Paise = number;

export const PAISE_PER_RUPEE = 100;

const MAX_SAFE = Number.MAX_SAFE_INTEGER;

export function isPaise(value: number): boolean {
  return Number.isSafeInteger(value);
}

export function assertPaise(value: number): asserts value is Paise {
  invariant(Number.isSafeInteger(value), `Amount must be integer paise, received ${String(value)}`);
}

export function sumPaise(values: readonly Paise[]): Paise {
  let total = 0;
  for (const value of values) {
    assertPaise(value);
    total += value;
    invariant(Number.isSafeInteger(total), "Amount sum overflowed the safe integer range");
  }
  return total;
}

export function negatePaise(value: Paise): Paise {
  assertPaise(value);
  return -value;
}

export function absPaise(value: Paise): Paise {
  assertPaise(value);
  return Math.abs(value);
}

export function clampPaise(value: Paise, min: Paise, max: Paise): Paise {
  assertPaise(value);
  return Math.min(Math.max(value, min), max);
}

export function toRupees(value: Paise): number {
  assertPaise(value);
  return value / PAISE_PER_RUPEE;
}

/**
 * Parses a user-entered rupee string into paise without `parseFloat`.
 * Accepts an optional sign, currency symbol/prefix, Indian or western grouping
 * commas, and at most two decimal places. Rejects silent rounding.
 */
export function parseRupees(input: string, options: { allowZero?: boolean } = {}): Result<Paise> {
  let text = input.trim();

  if (text === "") {
    return err(validationError("amount.empty", "Enter an amount."));
  }

  let negative = false;
  if (text.startsWith("-") || text.startsWith("\u2212")) {
    negative = true;
    text = text.slice(1).trim();
  } else if (text.startsWith("+")) {
    text = text.slice(1).trim();
  }

  // Currency markers: ₹, Rs, Rs., INR (case-insensitive).
  text = text.replace(/^(?:₹|inr|rs\.?)\s*/i, "").trim();

  if (!/^[0-9][0-9,]*(?:\.[0-9]*)?$/.test(text)) {
    return err(validationError("amount.invalid", "Use digits with at most two decimals."));
  }

  const [wholeRaw = "", fractionRaw = ""] = text.split(".");
  if (fractionRaw.length > 2) {
    return err(validationError("amount.precision", "Amounts are limited to two decimal places."));
  }

  // Validate Indian/western grouping: groups of 2 after a leading group of 1–3.
  const whole = wholeRaw.replace(/,/g, "");
  if (wholeRaw.includes(",") && !isValidGrouping(wholeRaw)) {
    return err(validationError("amount.grouping", "Check the digit grouping."));
  }
  if (whole === "") {
    return err(validationError("amount.invalid", "Enter an amount."));
  }

  const rupees = BigInt(whole);
  const paisePart = BigInt(fractionRaw.padEnd(2, "0"));
  const total = rupees * BigInt(PAISE_PER_RUPEE) + paisePart;

  if (total > BigInt(MAX_SAFE)) {
    return err(validationError("amount.too-large", "That amount is too large."));
  }

  const value = Number(total);
  if (value === 0 && !negative && !options.allowZero) {
    return err(validationError("amount.not-positive", "Enter an amount greater than zero."));
  }

  return ok(value === 0 ? 0 : negative ? -value : value);
}

function isValidGrouping(raw: string): boolean {
  const groups = raw.split(",");
  if (groups.length < 2) return false;
  if (!groups.every((group) => /^[0-9]+$/.test(group))) return false;
  const first = groups[0] ?? "";
  if (first.length < 1 || first.length > 3) return false;
  const rest = groups.slice(1);
  const last = rest[rest.length - 1] ?? "";
  const middle = rest.slice(0, -1);
  const western = rest.every((group) => group.length === 3);
  const indian = last.length === 3 && middle.every((group) => group.length === 2);
  return western || indian;
}

export type FormatPaiseOptions = {
  locale?: string;
  currency?: string;
  /** Hide the decimal part (used in compact cards). */
  wholeOnly?: boolean;
  /** Use the Indian grouping system explicitly. */
  currencyDisplay?: "symbol" | "code" | "name";
};

export function formatPaise(value: Paise, options: FormatPaiseOptions = {}): string {
  assertPaise(value);
  const {
    locale = "en-IN",
    currency = "INR",
    wholeOnly = false,
    currencyDisplay = "symbol",
  } = options;

  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency,
    currencyDisplay,
    minimumFractionDigits: wholeOnly ? 0 : 2,
    maximumFractionDigits: wholeOnly ? 0 : 2,
  }).format(value / PAISE_PER_RUPEE);
}

/**
 * Largest-remainder allocation (`09` §7.2). Weights are integer counts, so a
 * percentage must be expressed in basis points (1% = 100).
 *
 * The result always sums exactly to `total`, with ties broken by ascending
 * index, for positive, zero and negative totals alike.
 */
export function allocate(total: Paise, weights: readonly number[]): Paise[] {
  assertPaise(total);
  invariant(weights.length > 0, "allocate needs at least one weight");
  invariant(
    weights.every((weight) => Number.isSafeInteger(weight) && weight >= 0),
    "allocate weights must be non-negative integers",
  );

  const weightSum = weights.reduce((acc, weight) => acc + weight, 0);
  if (weightSum === 0) {
    invariant(total === 0, "Cannot allocate a non-zero total across zero weights");
    return weights.map(() => 0);
  }

  const bigTotal = BigInt(total);
  const bigWeightSum = BigInt(weightSum);

  const bases: Paise[] = [];
  const remainders: bigint[] = [];

  for (const weight of weights) {
    const numerator = bigTotal * BigInt(weight);
    let quotient = numerator / bigWeightSum;
    let remainder = numerator % bigWeightSum;
    if (remainder < 0n) {
      quotient -= 1n;
      remainder += bigWeightSum;
    }
    bases.push(Number(quotient));
    remainders.push(remainder);
  }

  const allocated = bases.reduce((acc, value) => acc + value, 0);
  let leftover = total - allocated;
  invariant(leftover >= 0 && leftover < weights.length, "Allocation remainder out of range");

  const order = weights
    .map((_, index) => index)
    .sort((a, b) => {
      const left = remainders[a] ?? 0n;
      const right = remainders[b] ?? 0n;
      if (left === right) return a - b;
      return left > right ? -1 : 1;
    });

  const result = [...bases];
  for (const index of order) {
    if (leftover === 0) break;
    result[index] = (result[index] ?? 0) + 1;
    leftover -= 1;
  }

  invariant(
    result.every((value) => (total >= 0 ? value >= 0 : value <= 0)),
    "Allocation produced a sign-inconsistent share",
  );
  invariant(
    sumPaise(result) === total,
    "Allocation invariant violated: shares must sum to the total",
  );
  return result;
}

/** Equal split; the leftover paise go to the earliest participants. */
export function allocateEqually(total: Paise, parts: number): Paise[] {
  invariant(Number.isSafeInteger(parts) && parts > 0, "allocateEqually needs at least one part");
  return allocate(
    total,
    Array.from({ length: parts }, () => 1),
  );
}

/** Percentages expressed in basis points (100 = 1%). */
export function allocateByPercent(total: Paise, percentsInBasisPoints: readonly number[]): Paise[] {
  return allocate(total, percentsInBasisPoints);
}

/** Format a rupee amount in compact INR notation (e.g. "₹1.2K", "₹5.5L").
 * Accepts integer paise; divides internally by PAISE_PER_RUPEE (100) before formatting.
 * Identical options used in `profile-screen.tsx` and `analyze-screen.tsx`.
 */
export function formatCompactRupees(value: Paise): string {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    notation: "compact",
    maximumFractionDigits: 1,
  }).format(value / PAISE_PER_RUPEE);
}
