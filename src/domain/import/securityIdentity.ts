/**
 * Deterministic normalization + validation for optional investment security
 * identity (ISIN and symbol). Pure domain logic: no React, no network, no
 * persistence. Missing identifiers remain unknown — nothing is fabricated.
 *
 * ISIN (ISO 6166): 12 alphanumeric characters — 2-letter country code +
 * 9-character national security identifier + 1 Luhn mod-10 check digit.
 * Symbol: exchange ticker; not globally unique, not owner-unique.
 */

const ALPHANUM = /^[A-Z0-9]+$/;

/** Map a single ISIN character to its numeric value (0-9, A=10 … Z=35). */
function charToDigit(ch: string): number {
  const code = ch.charCodeAt(0);
  if (code >= 48 && code <= 57) return code - 48; // '0'-'9'
  if (code >= 65 && code <= 90) return code - 55; // 'A'-'Z' → 10-35
  return -1;
}

/** Luhn mod-10 check digit over the full 12-character ISIN. */
function isinChecksumValid(isin: string): boolean {
  let total = 0;
  // Rightmost character (index length-1) is the check digit: not doubled.
  // Moving left, double every second digit (positions 2, 4, 6 … from right).
  for (let i = isin.length - 1; i >= 0; i--) {
    const digit = charToDigit(isin[i]!);
    if (digit < 0) return false;
    const fromRight = isin.length - 1 - i;
    let value = fromRight % 2 === 1 ? digit * 2 : digit;
    if (value > 9) value = (value % 10) + Math.floor(value / 10); // sum digits of product
    total += value;
  }
  return total % 10 === 0;
}

/**
 * Normalize and validate an ISIN. Returns the canonical uppercase ISIN when
 * well-formed and Luhn-valid, otherwise `null` (unknown — never fabricated).
 */
export function normalizeIsin(value: string): string | null {
  const isin = value.trim().toUpperCase();
  if (isin.length !== 12) return null;
  if (!ALPHANUM.test(isin)) return null;
  if (!isinChecksumValid(isin)) return null;
  return isin;
}

/**
 * Normalize a symbol: trim + uppercase. Symbols are not globally unique and
 * not owner-unique, so validation only requires a non-empty, whitespace-free
 * ticker. Returns `null` when absent or invalid (unknown, never fabricated).
 */
export function normalizeSymbol(value: string): string | null {
  const symbol = value.trim().toUpperCase();
  if (symbol.length === 0) return null;
  if (/\s/.test(symbol)) return null;
  return symbol;
}
