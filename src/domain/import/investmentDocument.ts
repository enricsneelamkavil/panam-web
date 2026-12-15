/**
 * B4.3a — conservative, deterministic investment / demat statement extraction.
 *
 * Reuses `Paise` integer money + `InstrumentType`. No fabrication: any field
 * not present in source is `unavailable`. Fractional investment units and
 * unit price / NAV are preserved as exact source decimal strings; money stays
 * integer paise. A holding snapshot is NOT a purchase. A valuation update is
 * NOT income or expense. Nothing here mutates records; approval is explicit
 * in the backend.
 */
import { isLocalDate, type LocalDate } from "../dates";
import { parseRupees, type Paise } from "../money";
import type { InstrumentType, Investment } from "../models/entities";
import { matchDematInvestment, type DematMatch, type MatchDematOptions } from "./dematMatcher";

export type InvestmentEvidence = {
  origin: "extracted" | "inferred" | "unavailable";
  sourceText: string | null;
  sourceLine: number | null;
};

/** Keep financial meaning distinct (requirement). */
export type InvestmentCandidateKind =
  | "holding-snapshot" // current holding + market value; NOT a purchase
  | "investment-transaction" // purchase / sale of units
  | "valuation-update" // price/market-value update; NOT income/expense
  | "cash-flow-event"; // dividend / charge / tax / other cash movement

export type InvestmentTransactionKind =
  "purchase" | "sale" | "dividend" | "charge" | "tax" | "transfer" | "other";

/** Exact source decimal preserved verbatim (fractional units / NAV); never coerced to paise. */
export type ExtractedDecimal = { value: string; source: string } | null;
/** Integer-paise money, only when source explicitly states a two-decimal amount. */
export type ExtractedMoney = { minor: Paise; source: string } | null;

export type InvestmentCandidate = {
  kind: InvestmentCandidateKind;
  /** purchase/sale for `investment-transaction`; null otherwise. */
  transactionKind: InvestmentTransactionKind | null;
  securityName: string | null;
  isin: string | null;
  assetType: InstrumentType | null;
  accountMasked: string | null;
  /** exact decimal quantity (fractional preserved); null when absent. */
  quantity: ExtractedDecimal;
  /** unit price / NAV as exact source decimal + separate integer-paise when exactly representable. */
  unitPriceDecimal: ExtractedDecimal;
  unitPriceMinor: ExtractedMoney;
  /** market value as integer paise when explicitly stated; null otherwise. Never synthesized. */
  marketValueMinor: ExtractedMoney;
  /** invested / purchase / sale amount in integer paise when explicitly stated; null otherwise. */
  amountMinor: ExtractedMoney;
  /** dividend / charge / tax amount in integer paise when explicitly stated. */
  cashFlowMinor: ExtractedMoney;
  /** valuation date for `valuation-update`; transaction date for `investment-transaction`. */
  date: LocalDate | null;
  valuationDate: LocalDate | null;
  /** original source text + line number. */
  sourceText: string;
  sourceLine: number;
  provenance: Record<string, InvestmentEvidence>;
  /** reuse existing matcher; explicit confirmation always required. */
  match: DematMatch;
  /** ambiguous security identifier / name match. */
  ambiguousMatch: boolean;
  /** quantity in source disagrees with an explicitly stated total. */
  quantityDiscrepancy: boolean;
  /** possible duplicate within this document. */
  possibleDuplicate: boolean;
};

export type InvestmentExtraction = {
  institution: string | null;
  accountMasked: string | null;
  periodStart: LocalDate | null;
  periodEnd: LocalDate | null;
  valuationDate: LocalDate | null;
  currency: "INR" | null;
  /** source format detected; conservative. */
  format: "cdsl-cas" | "nsdl-cas" | "mutual-fund-cas" | "broker" | "general";
  candidates: InvestmentCandidate[];
  rejected: { text: string; reason: string }[];
  provenance: Record<string, InvestmentEvidence>;
};

const ISIN = /\b[A-Z]{2}[A-Z0-9]{9}\d\b/;
const ISIN_FLAG = /\b[A-Z]{2}[A-Z0-9]{9}\d\b/i;
const DECIMAL = /^\d+(?:\.\d+)?$/;

const fmt =
  /\b(CDSL|Central Depository Services|NSDL|National Securities Depository|CAMS|KFintech|KFIN|Mutual Fund|Zerodha|Upstox|Groww|Angel|ICICI Direct|HDFC Securities|Kotak|SBI Securities|Broker)\b/i;
const fmtInstitution =
  /\b(CDSL|Central Depository Services|NSDL|National Securities Depository|CAMS|KFintech|KFIN|Zerodha|Upstox|Groww|Angel|ICICI Direct|HDFC Securities|Kotak|SBI Securities)\b/i;

// conservative asset-type mapping onto existing InstrumentType.
function assetTypeOf(text: string, fallback: InstrumentType | null): InstrumentType | null {
  if (/\b(mutual\s*fund|\bMF\b|scheme|NAV|folio)\b/i.test(text)) return "mutualFund";
  if (/\b(equity|stock|share|security|EQ)\b/i.test(text)) return "stock";
  if (/\b(epf|provident)\b/i.test(text)) return "epf";
  if (/\bgold\b/i.test(text)) return "gold";
  if (/\bsilver\b/i.test(text)) return "silver";
  if (/\bETF\b/i.test(text)) return "stock";
  return fallback;
}

const NOISE =
  /\b(total|subtotal|grand total|page \d|statement|terms|conditions|promo|offer|disclaimer|note|summary)\b/i;

function cleanMoney(raw: string): string | null {
  const t = raw
    .trim()
    .replace(/^(?:₹|inr|rs\.?)\s*/i, "")
    .replace(/,/g, "");
  return /^\d+\.\d{2}$/.test(t) ? t : null;
}
function money(raw: string | undefined | null): ExtractedMoney {
  if (!raw) return null;
  const cleaned = raw
    .trim()
    .replace(/^(?:₹|inr|rs\.?)\s*/i, "")
    .trim();
  const p = parseRupees(cleaned);
  return p.ok && p.value >= 0 ? { minor: p.value, source: raw.trim() } : null;
}
function dec(raw: string | undefined | null): ExtractedDecimal {
  if (!raw) return null;
  const t = raw.trim().replace(/,/g, "");
  return DECIMAL.test(t) ? { value: t, source: raw.trim() } : null;
}

const DATE_PATTERNS = [/\b\d{4}-\d{2}-\d{2}\b/, /\b\d{1,2}[-/]\d{1,2}[-/]\d{4}\b/];
function firstDate(text: string): LocalDate | null {
  for (const p of DATE_PATTERNS) {
    const m = text.match(p)?.[0];
    if (!m) continue;
    if (isLocalDate(m)) return m;
    const parts = m.split(/[/-]/);
    if (parts.length === 3) {
      const [a, b, c] = parts;
      const iso = `${c!.padStart(4, "20")}-${b!.padStart(2, "0")}-${a!.padStart(2, "0")}`;
      // assume DD-MM-YYYY when 4-digit year last; fall back year-first
      const isoYearFirst = `${a!.padStart(4, "20")}-${b!.padStart(2, "0")}-${c!.padStart(2, "0")}`;
      if (isLocalDate(iso)) return iso;
      if (isLocalDate(isoYearFirst)) return isoYearFirst;
    }
  }
  return null;
}

const TRANSFER =
  /\b(?:transfer(?:red)?(?:\s+(?:in|out|inward|outward))?|(?:inward|outward) transfer)\b/i;
export const OUTGOING_INVESTMENT_TRANSFER =
  /\b(?:transfer(?:red)?\s+(?:out|outward)|outward transfer)\b/i;
const PURCHASE = /\b(purchase|bought|buy|subscription|allotment|switch.?in|SIP|inward|buy\b)\b/i;
const SALE = /\b(sale|sold|sell|redemption|switch.?out|outward|redeemed)\b/i;
const DIVIDEND = /\b(dividend|interest payout|bonus)\b/i;
const CHARGE = /\b(charge|fee|brokerage|STT|expense ratio|commission)\b/i;
const TAXW = /\b(TDS|tax|GST|STT|stamp duty)\b/i;
const VALUATION =
  /\b(valuation|market value|closing value|current value|net asset value|NAV|market price)\b/i;

/** A statement movement must name the financial event before it can be posted. */
export function hasExplicitInvestmentOperation({
  transactionKind,
  sourceText,
}: Pick<InvestmentCandidate, "transactionKind" | "sourceText">): boolean {
  switch (transactionKind) {
    case "purchase":
      return /\b(?:purchase|purchased|bought|buy|subscription|SIP)\b/i.test(sourceText);
    case "sale":
      return /\b(?:sale|sold|sell|redemption|redeemed)\b/i.test(sourceText);
    case "dividend":
      return /\bdividend\b/i.test(sourceText);
    case "transfer":
      return OUTGOING_INVESTMENT_TRANSFER.test(sourceText);
    case "charge":
    case "tax":
      return !/\b(?:estimated|projected|expected|expense ratio)\b/i.test(sourceText);
    default:
      return false;
  }
}

export function dematReinvestmentDate(sourceText: string): string | undefined {
  return sourceText.match(
    /\b(?:acquired on|acquisition date|reinvested on)\s*[:=]?\s*(\d{4}-\d{2}-\d{2})\b/i,
  )?.[1];
}

export function dematTradeGross(sourceText: string): string | undefined {
  return sourceText.match(
    /\bgross(?:\s+(?:purchase|sale|trade))?\s+amount\s*[:=-]?\s*(?:₹|INR|Rs\.?)?\s*([\d,]+\.\d{2})(?![\d.])/i,
  )?.[1];
}

export function dematDividendAmounts(sourceText: string) {
  return {
    gross: sourceText.match(
      /\bgross(?:\s+dividend)?(?:\s+amount)?\s*[:=-]?\s*(?:₹|INR|Rs\.?)?\s*([\d,]+\.\d{2})(?![\d.])/i,
    )?.[1],
    net: sourceText.match(
      /\bnet(?:\s+dividend|\s+receipt)?(?:\s+amount)?\s*[:=-]?\s*(?:₹|INR|Rs\.?)?\s*([\d,]+\.\d{2})(?![\d.])/i,
    )?.[1],
    withholding: sourceText.match(
      /\b(?:tds|withholding|withheld)(?:\s+amount)?\s*[:=-]?\s*(?:₹|INR|Rs\.?)?\s*([\d,]+\.\d{2})(?![\d.])/i,
    )?.[1],
  };
}

/**
 * Deterministic conservative extraction. One candidate per relevant source line.
 * Never invents cost basis, market price, quantity, or a transaction.
 */
export function extractInvestmentDocument(
  text: string,
  investments: readonly Investment[] = [],
  explicitInvestmentId?: string,
): InvestmentExtraction {
  const normalized = text.replace(/\u0000/g, " ").replace(/\r/g, "\n");
  const lines = normalized
    .split("\n")
    .map((l) => l.replace(/[ \t]+/g, " ").trim())
    .filter(Boolean);

  const wholeFormat = detectFormat(normalized);
  const institution = lines.find((l) => fmtInstitution.test(l))?.match(fmtInstitution)?.[0] ?? null;
  const accountMasked = maskedAccount(normalized);

  const headerPeriod = statementPeriod(lines);
  const headerValuation = labeledDate(lines, /valuation\s+date|as\s+of|statement\s+date/i);
  const headerEv = (v: unknown, matcher: RegExp): InvestmentEvidence => {
    if (v === null) return { origin: "unavailable", sourceText: null, sourceLine: null };
    const idx = lines.findIndex((l) => matcher.test(l));
    return {
      origin: "extracted",
      sourceText: idx >= 0 ? lines[idx]! : null,
      sourceLine: idx >= 0 ? idx + 1 : null,
    };
  };

  const candidates: InvestmentCandidate[] = [];
  const rejected: { text: string; reason: string }[] = [];
  const seen = new Set<string>();

  for (const [i, line] of lines.entries()) {
    if (NOISE.test(line) && !VALUATION.test(line)) {
      // skip pure noise, but don't drop totals silently — record rejection
      rejected.push({ text: line, reason: "non-candidate line" });
      continue;
    }
    const isin = line.match(ISIN)?.[0] ?? null;
    const secName = securityName(line, isin);
    const quantity = extractQuantity(line);
    const unitPrice = extractUnitPrice(line);
    const marketValue = extractMoneyLabeled(
      line,
      /(?:market\s*value|current\s*value|closing\s*value|valuation|net\s*value|value)/i,
    );
    const amount = extractMoneyLabeled(
      line,
      /(?:invested|purchase\s*(?:price|amount)|cost|sale\s*(?:price|amount)|amount)/i,
    );
    const cashFlow = extractMoneyLabeled(
      line,
      /(?:dividend|charge|fee|tax|TDS|GST|STT|brokerage)/i,
    );
    const date = firstDate(line);
    const valDate = labeledDate([line], /valuation\s+date|as\s+of/i) ?? date;

    const kind = classify(line, marketValue, quantity, cashFlow, amount);
    if (!kind) {
      rejected.push({ text: line, reason: "no extractable investment fact" });
      continue;
    }

    const securityNameValue = secName;
    const nameKnown = !!securityNameValue && securityNameValue.toLowerCase().length >= 2;
    const match = matchDematInvestment(securityNameValue ?? "", investments, {
      explicitInvestmentId: explicitInvestmentId ?? "",
      isin: isin ?? "",
    } as const satisfies MatchDematOptions);
    // matching by reliable identifier: ISIN or confirmed account mapping reduces ambiguity;
    // name-only partial match (similarity 0.5) or unmatched name is ambiguous.
    const reliable =
      !!isin || (!!match.investment?.id && match.similarity === 1) || !!explicitInvestmentId;
    const finalAmbiguous =
      !reliable && (match.similarity === 0.5 || (match.similarity === 0 && !!securityNameValue));

    const financial = kind === "investment-transaction" || kind === "cash-flow-event";
    const operation = financial ? transactionKind(line) : null;
    // A distinct explicitly labeled movement ID can distinguish otherwise equal rows.
    const reference = financial
      ? line.match(/\b(?:trade|order|transaction)\s+(?:id|no\.?|number|ref(?:erence)?)\s*[:=#-]?\s*([A-Z0-9-]*\d[A-Z0-9-]*)\b/i)?.[1]
      : undefined;
    const fp = `${kind}|${operation ?? ""}|${securityNameValue ?? ""}|${isin ?? ""}|${date ?? ""}|${quantity?.value ?? ""}|${marketValue?.minor ?? amount?.minor ?? cashFlow?.minor ?? ""}|${reference ?? ""}`;
    const possibleDuplicate = seen.has(fp);
    if (!possibleDuplicate) seen.add(fp);

    const quantityDiscrepancy = quantityDiscrepancyCheck(line, quantity);

    candidates.push({
      kind,
      transactionKind: operation,
      securityName: securityNameValue,
      isin,
      assetType: assetTypeOf(line, wholeFormat === "mutual-fund-cas" ? "mutualFund" : null),
      accountMasked,
      quantity,
      unitPriceDecimal: unitPrice.decimal,
      unitPriceMinor: unitPrice.minor,
      marketValueMinor: marketValue,
      amountMinor: amount,
      cashFlowMinor: cashFlow,
      date,
      valuationDate: kind === "valuation-update" || kind === "holding-snapshot" ? valDate : null,
      sourceText: line,
      sourceLine: i + 1,
      provenance: {
        securityName: nameKnown
          ? { origin: "extracted", sourceText: securityNameValue, sourceLine: i + 1 }
          : { origin: "unavailable", sourceText: null, sourceLine: null },
        isin: isin
          ? { origin: "extracted", sourceText: isin, sourceLine: i + 1 }
          : { origin: "unavailable", sourceText: null, sourceLine: null },
        quantity: quantity
          ? { origin: "extracted", sourceText: quantity.source, sourceLine: i + 1 }
          : { origin: "unavailable", sourceText: null, sourceLine: null },
        unitPrice: unitPrice.decimal
          ? { origin: "extracted", sourceText: unitPrice.decimal.source, sourceLine: i + 1 }
          : { origin: "unavailable", sourceText: null, sourceLine: null },
        marketValue: marketValue
          ? { origin: "extracted", sourceText: marketValue.source, sourceLine: i + 1 }
          : { origin: "unavailable", sourceText: null, sourceLine: null },
        amount: amount
          ? { origin: "extracted", sourceText: amount.source, sourceLine: i + 1 }
          : { origin: "unavailable", sourceText: null, sourceLine: null },
        cashFlow: cashFlow
          ? { origin: "extracted", sourceText: cashFlow.source, sourceLine: i + 1 }
          : { origin: "unavailable", sourceText: null, sourceLine: null },
        date: date
          ? { origin: "extracted", sourceText: date, sourceLine: i + 1 }
          : { origin: "unavailable", sourceText: null, sourceLine: null },
      },
      match,
      ambiguousMatch: finalAmbiguous || (!nameKnown && !isin),
      quantityDiscrepancy,
      possibleDuplicate,
    });
  }

  return {
    institution,
    accountMasked,
    periodStart: headerPeriod.start,
    periodEnd: headerPeriod.end,
    valuationDate: headerValuation ?? headerPeriod.end,
    currency: /(?:₹|\bINR\b|\bRs\.?\s*\d)/i.test(normalized) ? "INR" : null,
    format: wholeFormat,
    candidates,
    rejected,
    provenance: {
      institution: headerEv(institution, fmtInstitution),
      accountMasked: headerEv(accountMasked, /account|a\/c|folio|client|bo|dp/i),
      periodStart: headerEv(headerPeriod.start, /period|from/i),
      periodEnd: headerEv(headerPeriod.end, /period|to|as\s+of/i),
      valuationDate: headerEv(headerValuation, /valuation\s+date|as\s+of|statement\s+date/i),
    },
  };
}

function detectFormat(text: string): InvestmentExtraction["format"] {
  if (/\bCDSL\b|Central Depository Services/i.test(text)) return "cdsl-cas";
  if (/\bNSDL\b|National Securities Depository/i.test(text)) return "nsdl-cas";
  if (
    /\bCAMS\b|KFintech|KFIN|mutual\s*fund\s*(?:statement|CAS)|consolidated\s+account\s+statement.*fund/i.test(
      text,
    )
  )
    return "mutual-fund-cas";
  if (
    fmt.test(text) &&
    /\b(Zerodha|Upstox|Groww|Angel|ICICI Direct|HDFC Securities|Kotak|SBI Securities|Broker)\b/i.test(
      text,
    )
  )
    return "broker";
  return "general";
}

function transactionKind(line: string): InvestmentTransactionKind {
  if (TRANSFER.test(line)) return "transfer";
  if (PURCHASE.test(line)) return "purchase";
  if (SALE.test(line)) return "sale";
  if (DIVIDEND.test(line)) return "dividend";
  if (TAXW.test(line)) return "tax";
  if (CHARGE.test(line)) return "charge";
  return "other";
}

function classify(
  line: string,
  marketValue: ExtractedMoney,
  quantity: ExtractedDecimal,
  cashFlow: ExtractedMoney,
  amount: ExtractedMoney,
): InvestmentCandidateKind | null {
  const hasMoney = !!(marketValue || amount || cashFlow);
  const hasName = !!securityName(line, line.match(ISIN)?.[0] ?? null);
  const hasIsin = ISIN_FLAG.test(line);
  const hasAnything = hasMoney || quantity || hasIsin;
  if (!hasAnything && !hasName) return null;

  if (TRANSFER.test(line) && (quantity || hasIsin)) return "investment-transaction";

  // cash-flow events take precedence when explicit
  if (DIVIDEND.test(line) && (cashFlow || amount)) return "cash-flow-event";
  if (TAXW.test(line) && !PURCHASE.test(line) && !SALE.test(line) && (cashFlow || amount))
    return "cash-flow-event";
  if (CHARGE.test(line) && !PURCHASE.test(line) && !SALE.test(line) && (cashFlow || amount))
    return "cash-flow-event";

  // explicit purchase/sale of units
  if (PURCHASE.test(line) && (quantity || amount || hasIsin)) return "investment-transaction";
  if (SALE.test(line) && (quantity || amount || hasIsin)) return "investment-transaction";

  // holding snapshot (security + quantity + market value, no buy/sell verb)
  if (!PURCHASE.test(line) && !SALE.test(line) && (marketValue || (quantity && hasName)))
    return "holding-snapshot";

  // pure valuation update
  if (VALUATION.test(line) && marketValue) return "valuation-update";

  if (hasAnything && (hasName || hasIsin)) return "holding-snapshot";
  return null;
}

function securityName(line: string, isin: string | null): string | null {
  let s = line;
  if (isin) s = s.replace(isin, " ");
  s = s
    .replace(/(?:₹|inr|rs\.?)\s*[\d,]+(?:\.\d+)?/gi, " ")
    .replace(/\b[\d,]+(?:\.\d+)?\s*(?:DR|CR)?\b/g, " ")
    .replace(/\b\d{4}-\d{2}-\d{2}\b/g, " ")
    .replace(/\b\d{1,2}[-/]\d{1,2}[-/]\d{4}\b/g, " ")
    .replace(
      /\b(market\s*value|current\s*value|closing\s*value|valuation|NAV|invested|purchase|sale|quantity|qty|units?|nos?\.?|holding|balance|amount|price|value|dividend|charge|fee|tax|TDS|GST|STT|ISIN|equity|share|stock|mutual\s*fund|MF|EQ|scheme|folio)\b/gi,
      " ",
    )
    .replace(/[|:;,()\[\]/]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (s.length < 2) return null;
  return s;
}

function maskedAccount(text: string): string | null {
  // masked source forms: XX1234, ****1234, XXXXX1234; labeled account/folio/client id.
  const masked = text.match(/\b[Xx*]{2,}(\d{4})\b/) ?? text.match(/\b[*Xx]{4}(\d{4})\b/);
  if (masked) return `****${masked[1]}`;
  const labeled = text.match(
    /\b(?:account|a\/c|folio|client\s*id|DP\s*ID|BO\s*ID|PAN)\s*(?:no\.?|number|#|id)?\s*[:#-]?\s*([A-Z0-9*X-]{4,24})\b/i,
  );
  if (!labeled) return null;
  const raw = labeled[1]!.replace(/^[Xx*]+/, "");
  const digits = raw.replace(/\D/g, "");
  if (digits.length >= 4) return `****${digits.slice(-4)}`;
  if (raw.length >= 4) return `****${raw.slice(-4)}`;
  return null;
}

function extractQuantity(line: string): ExtractedDecimal {
  const m =
    line.match(/\b(?:quantity|qty|units?|nos?\.?|balance|holding)\s*[:=]?\s*([\d,]+(?:\.\d+)?)/i) ??
    line.match(/\b([\d,]+\.\d+)\s*(?:units?|nos?\.?)\b/i);
  return dec(m?.[1] ?? null);
}

function extractUnitPrice(line: string): { decimal: ExtractedDecimal; minor: ExtractedMoney } {
  const m = line.match(
    /\b(?:NAV|net\s*asset\s*value|unit\s*price|price|rate|market\s*price)\s*[:=]?\s*(?:₹|inr|rs\.?)?\s*([\d,]+(?:\.\d+)?)/i,
  );
  if (!m?.[1]) return { decimal: null, minor: null };
  const raw = m[1];
  const cleaned = raw.replace(/,/g, "");
  const decimal = dec(cleaned);
  // integer paise only when exactly two-decimal money; NAV with >2 decimals preserved in `decimal` only
  const cm = cleanMoney(cleaned);
  const minor = cm ? money(cm) : null;
  return { decimal, minor };
}

function extractMoneyLabeled(line: string, label: RegExp): ExtractedMoney {
  // find amount near a label
  const re = new RegExp(
    label.source + String.raw`[^\d₹]{0,15}(?:₹|inr|rs\.?)?\s*([\d,]+\.\d{2})`,
    "i",
  );
  const m = line.match(re);
  if (m?.[1]) return money(m[1]);
  // fall back to last two-decimal amount on line when line itself matches label
  if (label.test(line)) {
    const amounts = [...line.matchAll(/\b[\d,]+\.\d{2}\b/g)].map((x) => x[0]);
    if (amounts.length) return money(amounts.at(-1)!);
  }
  return null;
}

function quantityDiscrepancyCheck(line: string, quantity: ExtractedDecimal): boolean {
  if (!quantity) return false;
  // explicit "qty X ... total value ... units Y" style disagreement is conservative; flag if two qty numbers present
  const nums = [
    ...line.matchAll(/\b(?:quantity|qty|units?|nos?\.?)\s*[:=]?\s*([\d,]+(?:\.\d+)?)/gi),
  ].map((x) => x[1]!.replace(/,/g, ""));
  if (nums.length >= 2) return nums[0] !== nums[1];
  return false;
}

function statementPeriod(lines: string[]): { start: LocalDate | null; end: LocalDate | null } {
  const periodLine = lines.find((l) =>
    /\b(statement\s+period|billing\s+period|period|from\s+date)\b/i.test(l),
  );
  if (!periodLine) return { start: null, end: null };
  const dates: LocalDate[] = [];
  for (const p of DATE_PATTERNS)
    for (const m of periodLine.matchAll(new RegExp(p.source, "g"))) {
      const d = firstDate(m[0]);
      if (d) dates.push(d);
    }
  // also extract all dates on period line
  for (const m of periodLine.matchAll(/\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}[-/]\d{1,2}[-/]\d{4}\b/g)) {
    const d = firstDate(m[0]);
    if (d && !dates.includes(d)) dates.push(d);
  }
  dates.sort();
  return { start: dates[0] ?? null, end: dates.at(-1) ?? null };
}

function labeledDate(lines: string[], label: RegExp): LocalDate | null {
  for (const l of lines)
    if (label.test(l)) {
      const d = firstDate(l);
      if (d) return d;
    }
  return null;
}
