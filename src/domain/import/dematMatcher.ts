/**
 * Demat investment matching + explicit confirmation; never updates invested
 * value. Extended in M1 to prefer reliable exact security identifiers (ISIN)
 * while preserving existing name-based candidate behavior. Multiple plausible
 * holdings remain ambiguous and require explicit review.
 */
import type { Investment } from "../models/entities";
import { normalizeIsin } from "./securityIdentity";

export type DematMatch = {
  investment: Investment | null;
  similarity: number;
  explicitConfirmationRequired: true;
};

export type MatchDematOptions = {
  /** Caller-confirmed investment id (explicit selection). */
  explicitInvestmentId?: string;
  /** Reliable security identifier from source, when available. */
  isin?: string | null;
  /** Holding account context, when known (one security per account). */
  accountId?: string;
};

function normalized(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}
function similar(a: string, b: string): boolean {
  const x = normalized(a),
    y = normalized(b);
  return x.length > 0 && (x === y || x.includes(y) || y.includes(x));
}

function matchByIsin(
  isin: string,
  investments: readonly Investment[],
  accountId?: string,
): Investment[] {
  const canonical = normalizeIsin(isin);
  if (!canonical) return [];
  return investments.filter((investment) => {
    if (investment.isin === undefined || investment.isin === null) return false;
    if (normalizeIsin(investment.isin) !== canonical) return false;
    if (accountId !== undefined && investment.accountId !== accountId) return false;
    return true;
  });
}

export function matchDematInvestment(
  name: string,
  investments: readonly Investment[],
  options: MatchDematOptions = {},
): DematMatch {
  const { explicitInvestmentId, isin, accountId } = options;

  if (explicitInvestmentId) {
    const explicit = investments.find((i) => i.id === explicitInvestmentId) ?? null;
    // A known holding-account context bounds even an explicit selection: a
    // user-confirmed id for a different account is conflicting evidence and
    // requires review, never an automatic cross-account match.
    if (
      explicit &&
      accountId !== undefined &&
      explicit.accountId !== undefined &&
      explicit.accountId !== null &&
      explicit.accountId !== accountId
    ) {
      return { investment: null, similarity: 0, explicitConfirmationRequired: true };
    }
    return {
      investment: explicit,
      similarity: explicit ? 1 : 0,
      explicitConfirmationRequired: true,
    };
  }

  // Reliable exact security identifier takes precedence. A valid ISIN that
  // matches nothing (or more than one holding) is conflicting/ambiguous
  // evidence and must NOT silently fall back to a name match.
  if (isin !== undefined && isin !== null && isin.trim() !== "") {
    const byIsin = matchByIsin(isin, investments, accountId);
    if (byIsin.length === 1) {
      return {
        investment: byIsin[0]!,
        similarity: 1,
        explicitConfirmationRequired: true,
      };
    }
    // Zero or multiple ISIN matches: ambiguous, requires explicit review.
    return {
      investment: null,
      similarity: 0,
      explicitConfirmationRequired: true,
    };
  }

  // No reliable identifier: preserve existing name-based candidate behavior.
  let best: Investment | null = null;
  let bestScore = 0;
  for (const investment of investments) {
    if (!similar(name, investment.name)) continue;
    const score = normalized(name) === normalized(investment.name) ? 1 : 0.5;
    if (score > bestScore) {
      best = investment;
      bestScore = score;
    }
  }
  return { investment: best, similarity: bestScore, explicitConfirmationRequired: true };
}
