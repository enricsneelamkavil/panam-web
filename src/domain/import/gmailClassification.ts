/**
 * FI2.3.2 — deterministic, evidence-based classification of staged Gmail
 * message content and individual attachments.
 *
 * Pure domain: text/evidence in, classification out. No AI, no network, no
 * persistence, no side effects. Composes ONLY existing parser evidence:
 * - attachment text: `parseStatementDocument` + `extractInvestmentDocument`
 *   (the same deterministic extractors behind statement and investment review);
 * - message content validity is decided by the caller using the existing
 *   transaction extraction + its published schema (same gate the transaction
 *   review uses), then mapped here.
 *
 * A password-protected document is never assigned a statement/investment type:
 * without decrypted text the available evidence is insufficient. Filenames are
 * metadata only and never confirm a document type. Unknown and ambiguous
 * documents stay reviewable because classification never gates any review
 * entry point; it only describes evidence.
 */
import { extractInvestmentDocument } from "./investmentDocument";
import { parseStatementDocument } from "./statementDocument";

/** Message content classification (a message's body is classified independently of its attachments). */
export type GmailContentKind = "transaction" | "none" | "unavailable";

/**
 * Minimal transaction evidence projected from the extraction the transaction
 * review itself already validated with its published schema. `null` means the
 * content produced no schema-valid extraction at all.
 */
export type EmailTransactionEvidence = {
  direction: string | null;
  amountMinor: number | null;
  restriction: string | null;
};

/**
 * Deterministic content kind. `unavailable` means the staged body is gone
 * (omitted or purged) so no evidence can exist; `none` means readable content
 * produced no reliable transaction evidence — a schema-valid but evidence-less
 * extraction (no direction, no amount, no restriction) does NOT make ordinary
 * mail transaction content. Neither kind creates or blocks a review; the
 * transaction review keeps its own eligibility rules.
 */
export function emailContentKind(input: {
  contentOmitted: boolean;
  hasBody: boolean;
  evidence: EmailTransactionEvidence | null;
}): GmailContentKind {
  if (input.contentOmitted || !input.hasBody) return "unavailable";
  const hasEvidence =
    input.evidence !== null &&
    (input.evidence.direction !== null ||
      input.evidence.amountMinor !== null ||
      input.evidence.restriction !== null);
  return hasEvidence ? "transaction" : "none";
}

/** Individual attachment classification (attachments of one message are classified independently). */
export type GmailDocumentClassification =
  | {
      kind: "statement";
      /** institution format detected by the existing statement parser. */
      format: "hdfc" | "icici" | "sbi" | "general";
      institution: string | null;
      accountLastFour: string | null;
      statementDate: string | null;
      periodStart: string | null;
      periodEnd: string | null;
      /** parsed statement transaction lines. */
      transactionLines: number;
    }
  | {
      kind: "investment";
      /** candidate kinds found by the existing investment extractor. */
      candidateKinds: string[];
      /** statement-style facts were also present (ambiguous document; stays reviewable both ways). */
      alsoStatementLike: boolean;
    }
  | { kind: "unknown"; reason: "unrecognized" | "malformed" };

/**
 * Classify decrypted, readable document text using existing extractor evidence.
 * Investment evidence takes precedence (consolidated account statements are
 * investment documents); bank/card statement evidence otherwise; neither →
 * unknown. Both evidence sets are reported when they coexist so the owner can
 * choose either existing review.
 */
export function classifyDocumentText(text: string): GmailDocumentClassification {
  const investment = extractInvestmentDocument(text);
  const candidateKinds = [
    ...new Set(investment.candidates.map((candidate) => candidate.kind)),
  ].sort();
  const statement = parseStatementDocument(text, [], []);
  const statementSignals = statementSignalsOf(statement);
  if (candidateKinds.length > 0)
    return { kind: "investment", candidateKinds, alsoStatementLike: statementSignals.length > 0 };
  if (statementSignals.length === 0) return { kind: "unknown", reason: "unrecognized" };
  return {
    kind: "statement",
    format: statement.format,
    institution: statement.facts.institution,
    accountLastFour: statement.facts.accountLastFour,
    statementDate: statement.facts.statementDate,
    periodStart: statement.facts.periodStart,
    periodEnd: statement.facts.periodEnd,
    transactionLines: statement.lines.length,
  };
}

function statementSignalsOf(statement: ReturnType<typeof parseStatementDocument>): string[] {
  const facts = statement.facts;
  const signals: string[] = [];
  if (facts.institution) signals.push("institution");
  if (facts.accountLastFour) signals.push("accountLastFour");
  if (facts.statementDate) signals.push("statementDate");
  if (facts.periodStart && facts.periodEnd) signals.push("period");
  if (facts.openingBalance !== null || facts.closingBalance !== null) signals.push("balance");
  if (facts.totalDue !== null || facts.minimumDue !== null || facts.dueDate)
    signals.push("paymentDue");
  if (facts.creditLimit !== null || facts.availableCredit !== null) signals.push("credit");
  if (statement.lines.length > 0) signals.push("transactionLines");
  return signals;
}
