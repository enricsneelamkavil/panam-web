/**
 * Historical investment valuations — `09` §8, MD08.
 *
 * Current value derives from the *latest eligible confirmed valuation*, not
 * from the latest import or modification timestamp. Entries are append-only
 * evidence: confirmed entries are never silently overwritten, merged or
 * re-ordered by import order.
 *
 * Pure domain logic: no React, Dexie, or network.
 */

import { compareLocalDates, isLocalDate, type LocalDate } from "@/domain/dates";

import type { Investment, InvestmentValuation, Paise, UUID } from "../models/entities";

export type ValuationConflictState =
  | { readonly kind: "none" }
  | {
      readonly kind: "unresolved";
      readonly valuationDate: LocalDate;
      readonly conflictingAmounts: readonly Paise[];
    }
  | {
      readonly kind: "resolved";
      readonly valuationDate: LocalDate;
      readonly resolvedMarketValueMinor: Paise;
      readonly resolvedValuationId?: UUID;
    };

export type ValuationSnapshot = {
  readonly currentValueMinor: Paise | undefined;
  readonly lastValuationDate: LocalDate | undefined;
};

/** Build a valuation entry with a stable identity. */
export function makeValuation(input: {
  readonly id: UUID;
  readonly source: string | undefined;
  readonly valuationDate: LocalDate;
  readonly marketValueMinor: Paise;
  readonly confirmed: boolean;
  readonly createdAt?: number;
}): InvestmentValuation {
  return {
    id: input.id,
    ...(input.source !== undefined ? { source: input.source } : {}),
    valuationDate: input.valuationDate,
    marketValueMinor: input.marketValueMinor,
    confirmed: input.confirmed,
    ...(input.createdAt !== undefined ? { createdAt: input.createdAt } : {}),
  };
}

/** Validate a valuation amount/date at a command boundary. */
export function validateValuation(input: {
  readonly marketValueMinor: unknown;
  readonly valuationDate: unknown;
}):
  | { ok: true; marketValueMinor: Paise; valuationDate: LocalDate }
  | { ok: false; reason: string } {
  const rawAmount = input.marketValueMinor;
  const rawDate = input.valuationDate;
  if (typeof rawAmount !== "number" || !Number.isSafeInteger(rawAmount) || rawAmount < 0) {
    return { ok: false, reason: "marketValueMinor must be a non-negative whole paise amount." };
  }
  if (typeof rawDate !== "string" || !isLocalDate(rawDate)) {
    return { ok: false, reason: "valuationDate must be a valid YYYY-MM-DD local date." };
  }
  return { ok: true, marketValueMinor: rawAmount, valuationDate: rawDate };
}

/**
 * The latest *eligible confirmed* valuation: confirmed, and dated on or before
 * `today` (future-dated evidence is not yet eligible). Returns `null` when
 * there is no eligible confirmed evidence — including when same-date confirmed
 * entries conflict on amount (never resolved by import order).
 */
export function currentValuation(
  investment: Investment,
  today: LocalDate,
): InvestmentValuation | null {
  const candidates = (investment.valuations ?? []).filter(
    (v) => v.confirmed && v.valuationDate <= today,
  );
  if (candidates.length === 0) return null;

  let maxDate: LocalDate | null = null;
  for (const c of candidates) {
    if (maxDate === null || compareLocalDates(c.valuationDate, maxDate) > 0) {
      maxDate = c.valuationDate;
    }
  }
  if (maxDate === null) return null;

  const atMax = candidates.filter((c) => c.valuationDate === maxDate);
  const amounts = new Set(atMax.map((c) => c.marketValueMinor));
  if (amounts.size === 1) return atMax[0]!;

  // Same-date conflicting evidence: no arbitrary source-priority ranking.
  // A deliberate, valid resolution may select a value; otherwise the existing
  // current snapshot is left untouched and explicit review is required.
  const conflict = investment.valuationConflict;
  if (
    conflict &&
    conflict.resolved &&
    conflict.valuationDate === maxDate &&
    isResolutionValid(conflict, atMax)
  ) {
    if (conflict.resolvedValuationId) {
      const selected = atMax.find((v) => v.id === conflict.resolvedValuationId);
      if (selected) return selected;
    }
    if (conflict.resolvedMarketValueMinor !== undefined) {
      // Explicitly confirmed manual value: not historical evidence, a stable
      // derived marker for display only.
      return {
        id: `resolution-${conflict.valuationDate}`,
        valuationDate: conflict.valuationDate,
        marketValueMinor: conflict.resolvedMarketValueMinor,
        confirmed: true,
      };
    }
  }
  return null;
}

/**
 * True when a recorded resolution still governs the evidence currently on the
 * conflict date: the selected evidence (if any) is still present, and no
 * materially different amount has been introduced since the resolution. A new
 * conflicting amount re-opens the conflict rather than silently extending an
 * old resolution.
 */
function isResolutionValid(
  conflict: NonNullable<Investment["valuationConflict"]>,
  atMax: readonly InvestmentValuation[],
): boolean {
  const currentAmounts = new Set(atMax.map((v) => v.marketValueMinor));
  if (
    currentAmounts.size !== conflict.conflictingAmounts.length ||
    [...currentAmounts].some((amount) => !conflict.conflictingAmounts.includes(amount))
  ) {
    return false;
  }
  if (conflict.resolvedValuationId) {
    const selected = atMax.find((v) => v.id === conflict.resolvedValuationId);
    if (!selected || selected.marketValueMinor !== conflict.resolvedMarketValueMinor) {
      return false;
    }
  }
  return true;
}

/**
 * Explicit conflict representation for the UI and callers: distinguishes an
 * unambiguous valuation from an unresolved same-date conflict and from an
 * explicitly resolved same-date conflict (MD15).
 */
export function valuationConflictState(
  investment: Investment,
  today: LocalDate,
): ValuationConflictState {
  const candidates = (investment.valuations ?? []).filter(
    (v) => v.confirmed && v.valuationDate <= today,
  );
  if (candidates.length === 0) return { kind: "none" };

  let maxDate: LocalDate | null = null;
  for (const c of candidates) {
    if (maxDate === null || compareLocalDates(c.valuationDate, maxDate) > 0) {
      maxDate = c.valuationDate;
    }
  }
  if (maxDate === null) return { kind: "none" };

  const atMax = candidates.filter((c) => c.valuationDate === maxDate);
  const amounts = new Set(atMax.map((c) => c.marketValueMinor));
  if (amounts.size === 1) return { kind: "none" };

  const conflict = investment.valuationConflict;
  if (
    conflict &&
    conflict.resolved &&
    conflict.valuationDate === maxDate &&
    isResolutionValid(conflict, atMax)
  ) {
    if (conflict.resolvedValuationId !== undefined) {
      return {
        kind: "resolved",
        valuationDate: maxDate,
        resolvedMarketValueMinor: conflict.resolvedMarketValueMinor!,
        resolvedValuationId: conflict.resolvedValuationId,
      };
    }
    return {
      kind: "resolved",
      valuationDate: maxDate,
      resolvedMarketValueMinor: conflict.resolvedMarketValueMinor!,
    };
  }
  return {
    kind: "unresolved",
    valuationDate: maxDate,
    conflictingAmounts: [...amounts].sort((a, b) => a - b),
  };
}

/**
 * Derive the `currentValueMinor`/`lastValuationDate` snapshot to store on the
 * holding. When there is eligible confirmed history, the latest one wins
 * (MD08). Otherwise the existing legacy snapshot is preserved — a legacy value
 * without a reliable date is never silently discarded or replaced by
 * unconfirmed/invalid evidence.
 */
export function valuationSnapshot(
  investment: Investment,
  today: LocalDate,
): ValuationSnapshot {
  const current = currentValuation(investment, today);
  if (current) {
    return {
      currentValueMinor: current.marketValueMinor,
      lastValuationDate: current.valuationDate,
    };
  }
  return {
    currentValueMinor: investment.currentValueMinor,
    lastValuationDate: investment.lastValuationDate,
  };
}

/**
 * Append a valuation entry to a holding's history, idempotent by source +
 * date + amount (replaying the same identified evidence does not duplicate it).
 * Distinct evidence (different source) with the same date and amount is kept
 * separate — never silently merged. Returns the holding with the entry
 * appended (or unchanged when it is a duplicate) and the derived snapshot.
 */
export function appendValuation(
  investment: Investment,
  entry: InvestmentValuation,
): { investment: Investment; duplicate: boolean } {
  const existing = investment.valuations ?? [];
  const isDuplicate = existing.some(
    (v) =>
      v.confirmed === entry.confirmed &&
      v.valuationDate === entry.valuationDate &&
      v.marketValueMinor === entry.marketValueMinor &&
      (v.source ?? "") === (entry.source ?? ""),
  );
  if (isDuplicate) {
    return { investment, duplicate: true };
  }
  return {
    investment: {
      ...investment,
      valuations: [...existing, entry],
    },
    duplicate: false,
  };
}
