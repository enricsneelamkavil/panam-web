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

/** A line that carries a rupee amount at its end is a complete transaction row. */
function isTransactionRow(line: string): boolean {
  return AMOUNT_AT_END.test(line);
}
/** A line carrying either an amount or a date anchors a transaction row. */
function hasAmountOrDate(line: string): boolean {
  return isTransactionRow(line) || extractSmartLocalDate(line) !== undefined;
}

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
  const rawLines = text.split(/\r?\n/).map((line) => line.trim());
  // Repeated header/footer detection: the same non-transaction line appearing
  // two or more times is a running header or footer, not evidence to post.
  const counts = new Map<string, number>();
  for (const line of rawLines) {
    if (line && !isTransactionRow(line) && !NOISE.test(line)) {
      counts.set(line, (counts.get(line) ?? 0) + 1);
    }
  }
  const repeated = new Set(
    [...counts.entries()]
      .filter(([, count]) => count >= 2)
      .map(([line]) => line),
  );

  const lines: StatementLineItem[] = [];
  const rejected: { text: string; reason: string }[] = [];
  let lastFourDigits: string | undefined;
  let pending: string[] = [];
  let pendingStartLine: number | undefined;

  const flushPending = () => {
    for (const fragment of pending) {
      rejected.push({ text: fragment, reason: "continuation without a transaction row" });
    }
    pending = [];
    pendingStartLine = undefined;
  };

  for (const [lineIndex, raw] of rawLines.entries()) {
    const line = raw.trim();
    if (!line) continue;
    const last = line.match(/\b(\d{4})\b/);
    if (last?.[1]) lastFourDigits = last[1];

    if (repeated.has(line)) {
      flushPending();
      rejected.push({ text: line, reason: "repeated header/footer" });
      continue;
    }
    if (NOISE.test(line)) {
      flushPending();
      rejected.push({ text: line, reason: "not a genuine transaction line" });
      continue;
    }

    if (isTransactionRow(line)) {
      const descriptionPrefix = pending.length ? pending.join(" ") + " " : "";
      pending = [];
      const sourceLine = pendingStartLine ?? lineIndex + 1;
      pendingStartLine = undefined;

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
      const description = (descriptionPrefix +
        line
          .replace(match[0], "")
          .replace(/\b(?:\d{4}-\d{2}-\d{2}|\d{1,2}[/-]\d{1,2}[/-]\d{4})\b/, "")
          .trim())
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
        sourceLine,
        ...(last?.[1] ? { lastFourDigits: last[1] } : {}),
      };
      // Each text row is review evidence. Identical rows can be separate postings.
      lines.push(item);
      continue;
    }

    // Continuation fragment of a wrapped transaction description: pure text
    // (no amount or date) that precedes a transaction row.
    if (!hasAmountOrDate(line)) {
      if (pendingStartLine === undefined) pendingStartLine = lineIndex + 1;
      pending.push(line);
      continue;
    }

    // Carries an amount or date but is not a complete transaction row: ambiguous
    // evidence, keep it reviewable rather than fabricating a split row.
    flushPending();
    rejected.push({ text: line, reason: "no positive amount at line end" });
  }
  flushPending();

  const reconciliation = reconcileStatement(lines, transactions, accounts);
  const start = lines.reduce<string | undefined>(
    (min, x) => (!min || x.localDate < min ? x.localDate : min),
    undefined,
  );
  const end = lines.reduce<string | undefined>(
    (max, x) => (!max || x.localDate > max ? x.localDate : max),
    undefined,
  );
  return {
    lines,
    rejected,
    ...(start && end ? { statementPeriod: { start, endExclusive: addDays(end, 1) } } : {}),
    ...(lastFourDigits ? { lastFourDigits } : {}),
    reconciliation,
    duplicatesRemoved: 0,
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
