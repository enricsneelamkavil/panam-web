import { err, ok, validationError, type Result } from "@/lib/result";
import { PAISE_PER_RUPEE, type Paise } from "./money";

/** Canonical unsigned base-10 string, compatible with extracted decimal values. */
export type UnitDecimal = string;

const scale = 12;
const factor = 10n ** BigInt(scale);
const maxWholeDigits = 15;

export function normalizeInvestmentDecimal(input: string): Result<UnitDecimal> {
  const text = input.trim();
  if (!/^[0-9]+(?:\.[0-9]+)?$/.test(text)) {
    return err(validationError("investment.decimal", "Enter an unsigned decimal number."));
  }
  const [wholeRaw = "", fractionRaw = ""] = text.split(".");
  const whole = wholeRaw.replace(/^0+(?=\d)/, "");
  const fraction = fractionRaw.replace(/0+$/, "");
  if (whole.length > maxWholeDigits || fraction.length > scale) {
    return err(
      validationError("investment.decimal-limit", "Use at most 15 whole and 12 fractional digits."),
    );
  }
  return ok(fraction === "" ? whole : `${whole}.${fraction}`);
}

/** Converts a canonical investment decimal to integer units at the shared scale. */
export function scaledInvestmentQuantity(value: UnitDecimal): bigint {
  const [whole, fraction = ""] = value.split(".");
  return BigInt(whole!) * factor + BigInt(fraction.padEnd(scale, "0"));
}

/** Converts a nonnegative scaled quantity back to its canonical decimal. */
export function investmentQuantityFromScale(value: bigint): UnitDecimal {
  const fraction = (value % factor).toString().padStart(scale, "0").replace(/0+$/, "");
  return fraction ? `${value / factor}.${fraction}` : String(value / factor);
}

/** Nearest integer, with an exact half rounded up. Inputs are nonnegative. */
export function roundInvestmentRatio(numerator: bigint, denominator: bigint): bigint {
  return (numerator * 2n + denominator) / (denominator * 2n);
}

export function addInvestmentQuantities(
  left: UnitDecimal,
  right: UnitDecimal,
): Result<UnitDecimal> {
  const a = normalizeInvestmentDecimal(left);
  if (!a.ok) return a;
  const b = normalizeInvestmentDecimal(right);
  if (!b.ok) return b;
  const sum = scaledInvestmentQuantity(a.value) + scaledInvestmentQuantity(b.value);
  return normalizeInvestmentDecimal(investmentQuantityFromScale(sum));
}

/** Multiply exact units by exact INR per unit, then round once to the nearest paise. */
export function acquisitionGrossMinor(
  quantity: UnitDecimal,
  unitPrice: UnitDecimal,
): Result<Paise> {
  const units = normalizeInvestmentDecimal(quantity);
  if (!units.ok) return units;
  const price = normalizeInvestmentDecimal(unitPrice);
  if (!price.ok) return price;
  const denominator = factor * factor;
  const numerator =
    scaledInvestmentQuantity(units.value) *
    scaledInvestmentQuantity(price.value) *
    BigInt(PAISE_PER_RUPEE);
  // Values are unsigned. An exact half-paise rounds up.
  const rounded = roundInvestmentRatio(numerator, denominator);
  if (rounded > BigInt(Number.MAX_SAFE_INTEGER)) {
    return err(validationError("investment.gross-overflow", "Investment gross is too large."));
  }
  return ok(Number(rounded));
}
