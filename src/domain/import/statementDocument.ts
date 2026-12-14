import { isLocalDate, type LocalDate } from "../dates";
import { parseRupees } from "../money";
import type { Transaction, Account } from "../models/entities";
import { parseStatementText } from "./statementParser";
import type { StatementLineItem } from "./statementReconciler";

export type StatementFacts = {
  institution: string | null;
  accountLastFour: string | null;
  statementDate: LocalDate | null;
  periodStart: LocalDate | null;
  periodEnd: LocalDate | null;
  openingBalance: number | null;
  closingBalance: number | null;
  totalDue: number | null;
  minimumDue: number | null;
  dueDate: LocalDate | null;
  creditLimit: number | null;
  availableCredit: number | null;
  rewardPoints: number | null;
  emiSummary: string | null;
  currency: string | null;
};
export type StatementFieldEvidence = {
  origin: "extracted" | "unavailable";
  sourceText: string | null;
  sourceLine: number | null;
};
export type ParsedStatementDocument = {
  facts: StatementFacts;
  fieldProvenance: Record<keyof StatementFacts, StatementFieldEvidence>;
  lines: StatementLineItem[];
  rejected: { text: string; reason: string }[];
  matchedCount: number;
  discrepancies: string[];
  format: "hdfc" | "icici" | "sbi" | "general";
  /** Independently identified account sections within the document. */
  sections: StatementSection[];
  /** Transaction rows that could not be reliably attributed to any section. */
  unattributed: StatementLineItem[];
};

/** One reliably identified account section of a (possibly consolidated) document. */
export type StatementSection = {
  /** Stable section identity within this document (position-based). */
  sectionId: string;
  /** Source line range this section spans (1-based, end exclusive). */
  lineRange: { start: number; end: number };
  institution: string | null;
  accountLastFour: string | null;
  instrument: "bank" | "creditCard" | null;
  boundaryReliable: boolean;
  periodStart: LocalDate | null;
  periodEnd: LocalDate | null;
  openingBalance: number | null;
  closingBalance: number | null;
  lines: StatementLineItem[];
  fieldProvenance: Partial<Record<keyof StatementFacts, StatementFieldEvidence>>;
  rejected: { text: string; reason: string }[];
  discrepancies: string[];
  warnings: string[];
  format: "hdfc" | "icici" | "sbi" | "general";
};

const datePattern = String.raw`\b(?:\d{4}-\d{2}-\d{2}|\d{1,2}[-/]\d{1,2}[-/]\d{4})\b`;
const datesIn = (text: string) =>
  [...text.matchAll(new RegExp(datePattern, "g"))]
    .map(([raw]) => {
      if (/^\d{4}-/.test(raw) && isLocalDate(raw)) return raw;
      const parts = raw.split(/[/-]/);
      if (parts.length !== 3) return null;
      const [a, b, c] = parts;
      const date = `${c}-${b!.padStart(2, "0")}-${a!.padStart(2, "0")}`;
      return isLocalDate(date) ? date : null;
    })
    .filter((value): value is LocalDate => value !== null);
const money = (text: string, label: RegExp) => {
  const values = [...text.matchAll(new RegExp(label.source, "gim"))].flatMap((match) => {
    const amount = match[1] ? parseRupees(match[1]) : null;
    return amount?.ok && amount.value > 0 ? [amount.value] : [];
  });
  return values.length > 0 && values.every((value) => value === values[0]) ? values[0]! : null;
};
const institutionParsers = [
  { format: "hdfc" as const, pattern: /HDFC\s+Bank/i },
  { format: "icici" as const, pattern: /ICICI\s+Bank/i },
  { format: "sbi" as const, pattern: /(?:State\s+Bank\s+of\s+India|SBI\s+Card)/i },
];

export function parseStatementDocument(
  text: string,
  transactions: readonly Transaction[],
  accounts: readonly Account[],
): ParsedStatementDocument {
  const normalized = text.replace(/[\u0000\u00a0]/g, " ").replace(/[ \t]+/g, " ");
  const sourceLines = normalized.split(/\r?\n/).map((line) => line.trim());
  const lines = sourceLines.filter(Boolean);
  const labeledDate = (labels: RegExp) => {
    const values = lines.filter((line) => labels.test(line)).flatMap(datesIn);
    return values.length && values.every((value) => value === values[0]) ? values[0]! : null;
  };
  const periodLines = lines.filter((line) =>
    /statement\s+period|billing\s+period|from\s+date/i.test(line),
  );
  const periodDates = periodLines.flatMap(datesIn);
  const dateCandidates = lines
    .filter((line) => /statement\s+date|generated\s+on|bill\s+date/i.test(line))
    .flatMap(datesIn);
  const periodStart =
    periodDates.length >= 2 && periodDates[0]! <= periodDates.at(-1)! ? periodDates[0]! : null;
  const periodEnd =
    periodDates.length >= 2 && periodDates[0]! <= periodDates.at(-1)! ? periodDates.at(-1)! : null;
  const accountMatches = [
    ...normalized.matchAll(
      /\b(?:account|a\/c|card)(?:\s+(?:number|no\.?))?\s*(?:ending\s*(?:in\s*)?)?[:#-]?\s*[Xx*•-]*(\d{4})\b/gi,
    ),
  ]
    .map((match) => match[1]!)
    .filter((value, index, all) => all.indexOf(value) === index);
  const accountLastFour = accountMatches.length === 1 ? accountMatches[0]! : null;
  const format =
    institutionParsers.find((parser) => parser.pattern.test(normalized))?.format ?? "general";
  const statementDate =
    dateCandidates.length && dateCandidates.every((value) => value === dateCandidates[0])
      ? dateCandidates[0]!
      : null;
  const facts: StatementFacts = {
    institution:
      institutionParsers
        .find((parser) => parser.format === format)
        ?.pattern.exec(normalized)?.[0] ?? null,
    accountLastFour,
    statementDate,
    periodStart,
    periodEnd,
    openingBalance: money(
      normalized,
      /^\s*opening\s+balance[^\d\n]{0,20}(?:₹|INR|Rs\.?\s*)?([\d,]+\.\d{2})/i,
    ),
    closingBalance: money(
      normalized,
      /^\s*closing\s+balance[^\d\n]{0,20}(?:₹|INR|Rs\.?\s*)?([\d,]+\.\d{2})/i,
    ),
    totalDue: money(
      normalized,
      /^\s*(?:total\s+amount\s+due|amount\s+due|total\s+due)[^\d\n]{0,20}(?:₹|INR|Rs\.?\s*)?([\d,]+\.\d{2})/i,
    ),
    minimumDue: money(
      normalized,
      /^\s*minimum\s+(?:amount\s+)?due[^\d\n]{0,20}(?:₹|INR|Rs\.?\s*)?([\d,]+\.\d{2})/i,
    ),
    dueDate: labeledDate(/(?:payment\s+)?due\s+date/i),
    creditLimit: money(
      normalized,
      /^\s*credit\s+limit[^\d\n]{0,20}(?:₹|INR|Rs\.?\s*)?([\d,]+\.\d{2})/i,
    ),
    availableCredit: money(
      normalized,
      /^\s*available\s+credit[^\d\n]{0,20}(?:₹|INR|Rs\.?\s*)?([\d,]+\.\d{2})/i,
    ),
    rewardPoints: (() => {
      const matches = [
        ...normalized.matchAll(
          /(?:reward|reward\s+points|points\s+earned)[^\d\n]{0,20}(\d{1,9})\b/gi,
        ),
      ].map((match) => Number(match[1]));
      return matches.length && matches.every((x) => x === matches[0]) ? matches[0]! : null;
    })(),
    emiSummary:
      lines.find(
        (line) =>
          /\bEMI\b/i.test(line) &&
          /\b(?:amount|months|tenure|installment|instalment)\b/i.test(line),
      ) ?? null,
    currency: /(?:₹|\bINR\b|\bRs\.?\s*\d)/i.test(normalized) ? "INR" : null,
  };
  const evidence = (value: unknown, matcher: RegExp): StatementFieldEvidence => {
    if (value === null) return { origin: "unavailable", sourceText: null, sourceLine: null };
    const sourceLine = lines.findIndex((line) => matcher.test(line));
    return sourceLine < 0
      ? { origin: "extracted", sourceText: null, sourceLine: null }
      : { origin: "extracted", sourceText: lines[sourceLine]!, sourceLine: sourceLine + 1 };
  };
  const fieldProvenance: ParsedStatementDocument["fieldProvenance"] = {
    institution: evidence(
      facts.institution,
      institutionParsers.find((parser) => parser.format === format)?.pattern ?? /$^/,
    ),
    accountLastFour: evidence(facts.accountLastFour, /\b(?:account|a\/c|card)\b/i),
    statementDate: evidence(
      facts.statementDate,
      /(?:statement\s+date|generated\s+on|bill\s+date)/i,
    ),
    periodStart: evidence(
      facts.periodStart,
      /(?:statement\s+period|billing\s+period|from\s+date)/i,
    ),
    periodEnd: evidence(facts.periodEnd, /(?:statement\s+period|billing\s+period|from\s+date)/i),
    openingBalance: evidence(facts.openingBalance, /opening\s+balance/i),
    closingBalance: evidence(facts.closingBalance, /closing\s+balance/i),
    totalDue: evidence(facts.totalDue, /(?:total\s+amount\s+due|amount\s+due|total\s+due)/i),
    minimumDue: evidence(facts.minimumDue, /minimum\s+(?:amount\s+)?due/i),
    dueDate: evidence(facts.dueDate, /(?:payment\s+)?due\s+date/i),
    creditLimit: evidence(facts.creditLimit, /credit\s+limit/i),
    availableCredit: evidence(facts.availableCredit, /available\s+credit/i),
    rewardPoints: evidence(facts.rewardPoints, /(?:reward|points)/i),
    emiSummary: evidence(facts.emiSummary, /\bEMI\b/i),
    currency: evidence(facts.currency, /(?:₹|\bINR\b|\bRs\.?\s*\d)/i),
  };
  // Keep line breaks so each occurrence retains its position in the source.
  const parseable = sourceLines.map((line) =>
    /(?:₹|\bINR\b|\bRs\.?\s*)[\d,]+\.\d{2}\s*(?:DR|CR|DEBIT|CREDIT)?\s*$/i.test(line) ||
    /\b[\d,]+\.\d{2}\s*(?:DR|CR|DEBIT|CREDIT)\b/i.test(line)
      ? line
      : "",
  );
  const parsed = parseStatementText(parseable.join("\n"), transactions, accounts);
  const discrepancies: string[] = [];
  if (facts.openingBalance !== null && facts.closingBalance !== null && parsed.lines.length) {
    const debits = parsed.lines
      .filter((line) => !line.isCredit)
      .reduce((sum, line) => sum + line.amountMinor, 0);
    const credits = parsed.lines
      .filter((line) => line.isCredit)
      .reduce((sum, line) => sum + line.amountMinor, 0);
    if (facts.openingBalance + credits - debits !== facts.closingBalance)
      discrepancies.push(
        "Opening balance plus extracted credits less debits does not equal the closing balance.",
      );
  }
  // Keep amounts due separate from posted transaction lines and never synthesize a transaction from them.
  const { sections, unattributed } = buildSections(sourceLines, parsed.lines);
  return {
    facts,
    fieldProvenance,
    lines: parsed.lines,
    rejected: parsed.rejected,
    matchedCount: parsed.reconciliation.matchedCount,
    discrepancies,
    format,
    sections,
    unattributed,
  };
}

const ACCOUNT_BOUNDARY =
  /^(?:(?:bank|savings|current)\s+)?(account|a\/c|(?:credit\s+)?card)(?:\s+(?:number|no\.?))?\s*(?:ending\s*(?:in\s*)?)?[:#-]?\s*[Xx*• -]*(\d{4})(?!\d)\b/i;
const FULLY_MASKED_ACCOUNT =
  /^(?:(?:bank|savings|current)\s+)?(account|a\/c|(?:credit\s+)?card)(?:\s+(?:number|no\.?))?\s*(?:ending\s*(?:in\s*)?)?[:#-]?\s*(?:[Xx*•]\s*){4,}$/i;
const ACCOUNT_HEADING =
  /^(?:(?:bank|savings|current)\s+)?(?:account|a\/c|(?:credit\s+)?card)\s*(?:(?:number|no\.?|ending)\b|[:#]|[Xx*•]+\s*\d|\d)/i;
const ADDITIONAL_ACCOUNT_HEADING = /\b(?:account|a\/c|card)\s+(?:number|no\.?|ending)\b/i;
const CONSOLIDATED =
  /\b(?:consolidated\s+(?:(?:bank|account|card)\s+)?statement|(?:multi[- ]account|multiple\s+accounts?)\s+statement)\b/i;
const INSTITUTION_LINE = /^(?:HDFC\s+Bank|ICICI\s+Bank|State\s+Bank\s+of\s+India|SBI\s+Card)\b/i;

function findSectionStarts(sourceLines: string[], transactionLines: readonly StatementLineItem[]) {
  const rowPositions = new Set(transactionLines.map((line) => line.sourceLine));
  const starts: { start: number; account: boolean; institution: boolean; last: number }[] = [];
  for (const [index, line] of sourceLines.entries()) {
    const position = index + 1;
    if (rowPositions.has(position)) continue;
    const account =
      ACCOUNT_HEADING.test(line) ||
      ADDITIONAL_ACCOUNT_HEADING.test(line) ||
      FULLY_MASKED_ACCOUNT.test(line);
    const institution = INSTITUTION_LINE.test(line);
    if (!account && !institution) continue;
    const previous = starts.at(-1);
    // Only join complementary header lines, and never across a transaction.
    if (
      account &&
      previous?.institution &&
      !previous.account &&
      position - previous.last <= 3 &&
      !sourceLines
        .slice(previous.last, index)
        .some((_, i) => rowPositions.has(previous.last + i + 1))
    ) {
      previous.account = true;
      previous.last = position;
    } else {
      starts.push({ start: position, account, institution, last: position });
    }
  }
  return starts;
}

/** Extract the facts reliably attributable to a single section's text region. */
function sectionFacts(sectionText: string): {
  institution: string | null;
  accountLastFour: string | null;
  format: "hdfc" | "icici" | "sbi" | "general";
  instrument: StatementSection["instrument"];
  boundaryReliable: boolean;
  explicitAccountHeader: boolean;
  periodStart: LocalDate | null;
  periodEnd: LocalDate | null;
  openingBalance: number | null;
  closingBalance: number | null;
} {
  const sectionLines = sectionText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const periodDates = sectionLines
    .filter((line) => /statement\s+period|billing\s+period|from\s+date/i.test(line))
    .flatMap(datesIn);
  const periodStart =
    periodDates.length >= 2 && periodDates[0]! <= periodDates.at(-1)! ? periodDates[0]! : null;
  const periodEnd =
    periodDates.length >= 2 && periodDates[0]! <= periodDates.at(-1)! ? periodDates.at(-1)! : null;
  const institution = sectionLines.flatMap((line) => line.match(INSTITUTION_LINE) ?? [])[0] ?? null;
  const format = institution
    ? (institutionParsers.find((parser) => parser.pattern.test(institution))?.format ?? "general")
    : "general";
  const headings = sectionLines.filter(
    (line) =>
      ACCOUNT_HEADING.test(line) ||
      ADDITIONAL_ACCOUNT_HEADING.test(line) ||
      FULLY_MASKED_ACCOUNT.test(line),
  );
  const accountMatch =
    headings.length === 1
      ? (ACCOUNT_BOUNDARY.exec(headings[0]!) ?? FULLY_MASKED_ACCOUNT.exec(headings[0]!))
      : null;
  const trailing = accountMatch ? headings[0]!.slice(accountMatch[0].length) : "";
  const ambiguous =
    headings.length > 0 &&
    (!accountMatch ||
      /\b(?:account|a\/c|card)\s*(?:ending|no\.?|number|[:#]|[Xx*• ]*\d)/i.test(trailing) ||
      /^\s*[-/]?\s*\d/.test(trailing));
  const accountLastFour = ambiguous ? null : (accountMatch?.[2] ?? null);
  const instrument = ambiguous
    ? null
    : accountMatch
      ? /card/i.test(accountMatch[1]!)
        ? "creditCard"
        : "bank"
      : /^SBI\s+Card$/i.test(institution ?? "")
        ? "creditCard"
        : null;
  function sectionBalance(label: "opening" | "closing") {
    const pattern = new RegExp(
      String.raw`^${label}\s+balance[^0-9+−-]{0,20}([+−-]?)\s*(?:₹|INR|Rs\.?)?\s*([+−-]?)\s*([\d,]+\.\d{2})$`,
      "i",
    );
    const values = sectionLines.flatMap((line) => {
      const match = pattern.exec(line);
      if (!match || (match[1] && match[2])) return [];
      const amount = parseRupees(`${match[1] || match[2]}${match[3]}`, { allowZero: true });
      return amount.ok ? [amount.value] : [];
    });
    return values.length && values.every((value) => value === values[0]) ? values[0]! : null;
  }
  const openingBalance = sectionBalance("opening");
  const closingBalance = sectionBalance("closing");
  return {
    institution,
    accountLastFour,
    instrument,
    boundaryReliable: !ambiguous,
    explicitAccountHeader: Boolean(accountMatch) && !ambiguous,
    format,
    periodStart,
    periodEnd,
    openingBalance,
    closingBalance,
  };
}

function buildSections(
  sourceLines: string[],
  transactionLines: readonly StatementLineItem[],
): { sections: StatementSection[]; unattributed: StatementLineItem[] } {
  const starts = findSectionStarts(sourceLines, transactionLines);
  const unresolvedDocument =
    starts.length < 2 && sourceLines.some((line) => CONSOLIDATED.test(line));
  const ranges: { start: number; end: number }[] =
    starts.length === 0
      ? [{ start: 1, end: sourceLines.length + 1 }]
      : starts.map((s, index) => ({
          start: s.start,
          end: index + 1 < starts.length ? starts[index + 1]!.start : sourceLines.length + 1,
        }));
  const unattributed: StatementLineItem[] = [];
  const positions = new Set(transactionLines.map((line) => line.sourceLine));
  const sections: StatementSection[] = ranges.map((range, index) => {
    const sectionText = sourceLines
      .slice(range.start - 1, range.end - 1)
      .map((line, index) => (positions.has(range.start + index) ? "" : line))
      .join("\n");
    const {
      institution,
      accountLastFour,
      instrument,
      boundaryReliable: reliableHeader,
      explicitAccountHeader,
      format,
      periodStart,
      periodEnd,
      openingBalance,
      closingBalance,
    } = sectionFacts(sectionText);
    const boundaryReliable =
      reliableHeader && !unresolvedDocument && (ranges.length === 1 || explicitAccountHeader);
    const lines = transactionLines.filter(
      (line) =>
        boundaryReliable &&
        line.sourceLine !== undefined &&
        line.sourceLine >= range.start &&
        line.sourceLine < range.end,
    );
    const section: StatementSection = {
      sectionId: `section-${index + 1}`,
      lineRange: { start: range.start, end: range.end },
      institution,
      accountLastFour,
      instrument,
      boundaryReliable,
      periodStart,
      periodEnd,
      openingBalance,
      closingBalance,
      lines,
      fieldProvenance: {},
      rejected: [],
      discrepancies: [],
      warnings: [],
      format,
    };
    if (!boundaryReliable)
      section.warnings.push("The account boundary is ambiguous. Its rows cannot be approved.");
    if (!section.accountLastFour)
      section.warnings.push("No reliable account identifier in this section.");
    if (!section.periodStart || !section.periodEnd)
      section.warnings.push("Statement period not reliably attributable to this section.");
    if (section.openingBalance === null || section.closingBalance === null)
      section.warnings.push("Opening/closing balance not reliably attributable to this section.");
    return section;
  });
  const covered = new Set<number>();
  for (const section of sections)
    for (const line of section.lines)
      if (line.sourceLine !== undefined) covered.add(line.sourceLine);
  for (const line of transactionLines)
    if (line.sourceLine === undefined || !covered.has(line.sourceLine)) unattributed.push(line);
  return { sections, unattributed };
}

/** Parse a document into independent account sections plus any unattributed rows. */
export function parseStatementSections(
  text: string,
  transactions: readonly Transaction[],
  accounts: readonly Account[],
): { sections: StatementSection[]; unattributed: StatementLineItem[] } {
  const normalized = text.replace(/[\u0000\u00a0]/g, " ").replace(/[ \t]+/g, " ");
  const sourceLines = normalized
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const parseable = sourceLines.map((line) =>
    /(?:₹|\bINR\b|\bRs\.?\s*)[\d,]+\.\d{2}\s*(?:DR|CR|DEBIT|CREDIT)?\s*$/i.test(line) ||
    /\b[\d,]+\.\d{2}\s*(?:DR|CR|DEBIT|CREDIT)\b/i.test(line)
      ? line
      : "",
  );
  const parsed = parseStatementText(parseable.join("\n"), transactions, accounts);
  return buildSections(sourceLines, parsed.lines);
}
