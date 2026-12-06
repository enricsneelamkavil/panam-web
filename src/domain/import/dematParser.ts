/** Conservative demat valuation extraction; explicit confirmation always required. */
import { parseRupees } from "../money";
import { isLocalDate } from "../dates";
import type { Investment } from "../models/entities";
import { matchDematInvestment, type DematMatch } from "./dematMatcher";

export type DematHoldingDraft = {
  name: string;
  currentValueMinor: number;
  rawCurrentValue: string;
  valuationDate?: string;
  genuine: boolean;
  sourceExcerpt: string;
  match: DematMatch;
};

export function extractDematHoldings(
  text: string,
  investments: readonly Investment[],
): DematHoldingDraft[] {
  const holdings: DematHoldingDraft[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || !isGenuineHolding(line)) continue;
    const amount = line.match(/(?:₹|rs\.?|inr)?\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)\s*$/i);
    if (!amount?.[1]) continue;
    const parsed = parseRupees(amount[1], { allowZero: false });
    if (!parsed.ok) continue;
    const name = line
      .replace(amount[0], "")
      .replace(/\b\d{4}-\d{2}-\d{2}\b/, "")
      .trim();
    if (name.length < 2 || !nameAppearsInSource(name, text)) continue;
    const date = line.match(/\b\d{4}-\d{2}-\d{2}\b/)?.[0];
    holdings.push({
      name,
      currentValueMinor: parsed.value,
      rawCurrentValue: amount[1],
      ...(date && isLocalDate(date) ? { valuationDate: date } : {}),
      genuine: true,
      sourceExcerpt: line,
      match: matchDematInvestment(name, investments),
    });
  }
  return holdings;
}
function isGenuineHolding(line: string): boolean {
  return !/\b(total|subtotal|statement|page|invested|purchase|contribution|tax|charges|opening|closing|terms|conditions|promo)\b/i.test(
    line,
  );
}
export function nameAppearsInSource(name: string, source: string): boolean {
  return source.toLowerCase().includes(name.toLowerCase());
}
