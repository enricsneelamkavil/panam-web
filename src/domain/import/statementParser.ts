/** Conservative statement-line extraction; no AI/fabrication; review required. */
import { addDays } from "../dates";
import { parseRupees } from "../money";
import {
  reconcileStatement,
  type ReconcileResult,
  type StatementLineItem,
} from "./statementReconciler";
import type { Account, Transaction } from "../models/entities";
import { extractSmartLocalDate } from "./transactionParser";

const AMOUNT_AT_END =
  /(?:₹|rs\.?|inr)?\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)\s*(cr|dr|credit|debit)?\s*$/i;
const NOISE =
  /\b(total|subtotal|opening balance|closing balance|balance carried|page \d|statement period|terms|conditions|promo|offer|cashback offer|fee schedule|interest rate|payment due date|minimum payment|gst summary|tax summary)\b/i;

export type StatementParseResult = {
  lines: StatementLineItem[];
  rejected: { text: string; reason: string }[];
  statementPeriod?: { start: string; endExclusive: string };
  lastFourDigits?: string;
  reconciliation: ReconcileResult;
  duplicatesRemoved: number;
};

export function parseStatementText(
  text: string,
  transactions: readonly Transaction[],
  accounts: readonly Account[],
): StatementParseResult {
  const lines: StatementLineItem[] = [];
  const rejected: { text: string; reason: string }[] = [];
  let duplicatesRemoved = 0;
  let lastFourDigits: string | undefined;
  for (const [lineIndex, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (!line) continue;
    const last = line.match(/\b(\d{4})\b/);
    if (last?.[1]) lastFourDigits = last[1];
    if (!isGenuineTransaction(line)) {
      rejected.push({ text: line, reason: "not a genuine transaction line" });
      continue;
    }
    const match = line.match(AMOUNT_AT_END);
    if (!match?.[1]) {
      rejected.push({ text: line, reason: "no positive amount at line end" });
      continue;
    }
    const parsed = parseRupees(match[1], { allowZero: false });
    if (!parsed.ok) {
      rejected.push({ text: line, reason: "invalid amount" });
      continue;
    }
    const localDate = extractSmartLocalDate(line);
    if (!localDate) {
      rejected.push({ text: line, reason: "no valid date" });
      continue;
    }
    const description = line
      .replace(match[0], "")
      .replace(/\b(?:\d{4}-\d{2}-\d{2}|\d{1,2}[/-]\d{1,2}[/-]\d{4})\b/, "")
      .trim();
    const isCredit =
      /\b(cr|refund|reversal)\b/i.test(line) ||
      match[2]?.toLowerCase() === "cr" ||
      match[2]?.toLowerCase() === "credit";
    const item: StatementLineItem = {
      amountMinor: parsed.value,
      isCredit,
      localDate,
      description,
      sourceText: line,
      sourceLine: lineIndex + 1,
      ...(last?.[1] ? { lastFourDigits: last[1] } : {}),
    };
    if (lines.some((x) => isLikelyDuplicate(x, item))) {
      duplicatesRemoved += 1;
      continue;
    }
    lines.push(item);
  }
  const deduped = lines.filter(
    (line, index) => lines.findIndex((other) => isLikelyDuplicate(line, other)) === index,
  );
  const reconciliation = reconcileStatement(deduped, transactions, accounts);
  const start = deduped.reduce<string | undefined>(
    (min, x) => (!min || x.localDate < min ? x.localDate : min),
    undefined,
  );
  const end = deduped.reduce<string | undefined>(
    (max, x) => (!max || x.localDate > max ? x.localDate : max),
    undefined,
  );
  return {
    lines: deduped,
    rejected,
    ...(start && end ? { statementPeriod: { start, endExclusive: addDays(end, 1) } } : {}),
    ...(lastFourDigits ? { lastFourDigits } : {}),
    reconciliation,
    duplicatesRemoved: duplicatesRemoved + lines.length - deduped.length,
  };
}
export function isGenuineTransaction(text: string): boolean {
  return text.trim().length > 0 && !NOISE.test(text);
}
export function amountAppearsInSource(amountMinor: number, source: string): boolean {
  const absolute = Math.abs(amountMinor);
  const rupees = Math.trunc(absolute / 100);
  const fraction = String(absolute % 100).padStart(2, "0");
  const needle = `${rupees}.${fraction}`;
  return (
    source.includes(needle) ||
    source.includes(needle.replace(".", ",")) ||
    source.includes(amountMinor.toString())
  );
}
export function isLikelyDuplicate(a: StatementLineItem, b: StatementLineItem): boolean {
  return (
    a.amountMinor === b.amountMinor &&
    a.isCredit === b.isCredit &&
    Math.abs(Date.parse(a.localDate) - Date.parse(b.localDate)) <= 86400000 &&
    a.description.trim().toLowerCase() === b.description.trim().toLowerCase()
  );
}
