/** Demat name matching + explicit confirmation; never updates invested value. */
import type { Investment } from "../models/entities";

export type DematMatch = {
  investment: Investment | null;
  similarity: number;
  explicitConfirmationRequired: true;
};

function normalized(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}
function similar(a: string, b: string): boolean {
  const x = normalized(a),
    y = normalized(b);
  return x.length > 0 && (x === y || x.includes(y) || y.includes(x));
}

export function matchDematInvestment(
  name: string,
  investments: readonly Investment[],
  explicitInvestmentId?: string,
): DematMatch {
  if (explicitInvestmentId) {
    const explicit = investments.find((i) => i.id === explicitInvestmentId) ?? null;
    return {
      investment: explicit,
      similarity: explicit ? 1 : 0,
      explicitConfirmationRequired: true,
    };
  }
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
