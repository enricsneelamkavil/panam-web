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

function scaled(value: UnitDecimal): bigint {
  const [whole, fraction = ""] = value.split(".");
  return BigInt(whole!) * factor + BigInt(fraction.padEnd(scale, "0"));
}

export function addInvestmentQuantities(
  left: UnitDecimal,
  right: UnitDecimal,
): Result<UnitDecimal> {
  const a = normalizeInvestmentDecimal(left);
  if (!a.ok) return a;
  const b = normalizeInvestmentDecimal(right);
  if (!b.ok) return b;
  const sum = scaled(a.value) + scaled(b.value);
  return normalizeInvestmentDecimal(
    `${sum / factor}.${(sum % factor).toString().padStart(scale, "0")}`,
  );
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
  const numerator = scaled(units.value) * scaled(price.value) * BigInt(PAISE_PER_RUPEE);
  // Values are unsigned. An exact half-paise rounds up.
  const rounded = (numerator + denominator / 2n) / denominator;
  if (rounded > BigInt(Number.MAX_SAFE_INTEGER)) {
    return err(validationError("investment.gross-overflow", "Acquisition gross is too large."));
  }
  return ok(Number(rounded));
}
