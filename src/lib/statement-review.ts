import { z } from "zod";

import { isLocalDate } from "@/domain/dates";
import type { StatementFacts } from "@/domain/import/statementDocument";
import type { StatementLineItem } from "@/domain/import/statementReconciler";
import type { PaymentMethod, TransactionType } from "@/domain/models/entities";

/** Transaction types the statement backend accepts on an approved line. */
export const statementLineTypes = [
  "income",
  "expense",
  "refund",
  "interest",
  "dividend",
  "taxAndFee",
] as const satisfies readonly TransactionType[];
export type StatementLineType = (typeof statementLineTypes)[number];

const localDate = z.string().refine((value) => isLocalDate(value) && !value.startsWith("0000-"));
const lastFour = z.string().regex(/^\d{4}$/);
const nullableLocalDate = localDate.nullable();

/** Mirrors backend `statementFacts`. Fields are optional (not required) so that
 *  unprocessed/password-protected/extracted/legacy statements with empty or
 *  partial metadata can validate without fabricating financial values. */
export const statementFactsSchema = z.object({
  institution: z.string().nullable().optional(),
  accountLastFour: lastFour.nullable().optional(),
  statementDate: nullableLocalDate.optional(),
  periodStart: nullableLocalDate.optional(),
  periodEnd: nullableLocalDate.optional(),
  openingBalance: z.int().nullable().optional(),
  closingBalance: z.int().nullable().optional(),
  totalDue: z.int().nullable().optional(),
  minimumDue: z.int().nullable().optional(),
  dueDate: nullableLocalDate.optional(),
  creditLimit: z.int().nullable().optional(),
  availableCredit: z.int().nullable().optional(),
  rewardPoints: z.int().nullable().optional(),
  emiSummary: z.string().nullable().optional(),
  currency: z.string().nullable().optional(),
});
export type StatementFactsInput = z.infer<typeof statementFactsSchema>;

const fieldEvidence = z.object({
  origin: z.enum(["extracted", "inferred", "user-confirmed", "unavailable"]),
  sourceText: z.string().nullable(),
  sourceLine: z.int().positive().nullable(),
});
export type FieldEvidence = z.infer<typeof fieldEvidence>;
export const fieldProvenanceSchema = z.record(z.string(), fieldEvidence);

/** Mirrors backend `statementLine`. */
export const statementLineSchema = z.object({
  amountMinor: z.int().positive(),
  isCredit: z.boolean(),
  localDate,
  description: z.string().max(500),
  lastFourDigits: lastFour.optional(),
  sourceText: z.string().max(5000).optional(),
  sourceLine: z.int().positive().optional(),
});
export type StatementLineInput = z.infer<typeof statementLineSchema>;

/** A line ready for human-confirmed approval; mirrors backend `statementDraft`. */
export const statementDraftSchema = statementLineSchema.extend({
  type: z.enum(statementLineTypes),
  accountId: z.string().min(1).max(512),
  categoryId: z.string().min(1).max(512),
  paymentMethod: z.enum(["cash", "upi", "card", "netBanking", "wallet", "other"]).nullable(),
});
export type StatementDraft = z.infer<typeof statementDraftSchema>;

const storedLine = z.object({
  id: z.uuid(),
  statementId: z.uuid(),
  fingerprint: z.string(),
  extracted: statementLineSchema.passthrough(),
  confirmed: statementDraftSchema.passthrough().nullable(),
  transactionId: z.string().nullable(),
  decision: z.enum(["ignored", "imported"]).nullable(),
});
export type StoredStatementLine = z.infer<typeof storedLine>;

/** Accept partial legacy metadata while retaining extension fields. */
const statementMetadata = statementFactsSchema
  .extend({ fieldProvenance: fieldProvenanceSchema.optional() })
  .passthrough();

export const statementSchema = z.object({
  id: z.uuid(),
  revision: z.uuid(),
  sourceName: z.string(),
  sha256: z.string(),
  metadata: statementMetadata.nullable(),
  sourceDeletedAt: z.string().nullable(),
  createdAt: z.string(),
  lines: z.array(storedLine),
});
export type Statement = z.infer<typeof statementSchema>;

export const statementsSchema = z.object({ statements: z.array(statementSchema) });

export const unlockResultSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("unlocked"),
    text: z.string(),
    pageCount: z.number(),
    rememberedPasswordId: z.string().nullable(),
    canRemember: z.boolean(),
    unlockToken: z.string().optional(),
  }),
  z.object({ status: z.literal("password-required") }),
  z.object({ status: z.literal("incorrect-password") }),
  z.object({ status: z.literal("malformed") }),
]);
export type UnlockResult = z.infer<typeof unlockResultSchema>;

export const statementOutcomeSchema = z.object({
  id: z.uuid(),
  status: z.enum(["imported", "failed"]),
  transactionId: z.string().optional(),
  message: z.string().optional(),
});
export type StatementOutcome = z.infer<typeof statementOutcomeSchema>;

export const approveResultSchema = z.object({ outcomes: z.array(statementOutcomeSchema) });

/** Saved-password scopes; passwords are never returned to the client. */
export type SavedPasswordScope = {
  accountId: string | null;
  ruleId: string | null;
  institutionKey: string | null;
};

/** Safe saved-password metadata returned by the backend; never any credential material. */
export const savedPasswordSchema = z.object({
  id: z.uuid(),
  institutionKey: z.string().nullable(),
  accountId: z.string().nullable(),
  accountName: z.string().nullable(),
  ruleId: z.uuid().nullable(),
  ruleSender: z.string().nullable(),
  createdAt: z.string().nullable(),
  updatedAt: z.string().nullable(),
});
export type SavedPassword = z.infer<typeof savedPasswordSchema>;
export const savedPasswordsSchema = z.object({ credentials: z.array(savedPasswordSchema) });
export const savedPasswordResultSchema = z.object({
  saved: z.boolean(),
  credential: savedPasswordSchema,
});

/** Kept for backwards-compatible scope labels. */
export type SavedPasswordEntry = SavedPassword;

export const factsOriginLabel: Record<FieldEvidence["origin"], string> = {
  extracted: "Extracted",
  inferred: "Inferred",
  "user-confirmed": "Confirmed by you",
  unavailable: "Unknown",
};

export const UNKNOWN_LABEL = "Unknown";

/** Convert domain parsed facts into backend-shaped input, keeping nulls as unknown. */
export function factsToInput(facts: StatementFacts): StatementFactsInput {
  return {
    institution: facts.institution,
    accountLastFour:
      facts.accountLastFour && /^\d{4}$/.test(facts.accountLastFour) ? facts.accountLastFour : null,
    statementDate: facts.statementDate,
    periodStart: facts.periodStart,
    periodEnd: facts.periodEnd,
    openingBalance: facts.openingBalance,
    closingBalance: facts.closingBalance,
    totalDue: facts.totalDue,
    minimumDue: facts.minimumDue,
    dueDate: facts.dueDate,
    creditLimit: facts.creditLimit,
    availableCredit: facts.availableCredit,
    rewardPoints: facts.rewardPoints,
    emiSummary: facts.emiSummary,
    currency: facts.currency,
  };
}

export function lineToInput(line: StatementLineItem): StatementLineInput {
  return {
    amountMinor: line.amountMinor,
    isCredit: line.isCredit,
    localDate: line.localDate,
    description: line.description,
    ...(line.lastFourDigits && /^\d{4}$/.test(line.lastFourDigits)
      ? { lastFourDigits: line.lastFourDigits }
      : {}),
    ...(line.sourceText ? { sourceText: line.sourceText.slice(0, 5000) } : {}),
    ...(line.sourceLine && line.sourceLine > 0 ? { sourceLine: line.sourceLine } : {}),
  };
}

export type StatementStatusKey =
  | "source-added"
  | "password-required"
  | "unlocked"
  | "malformed"
  | "needs-review"
  | "incomplete-extraction"
  | "partially-reviewed"
  | "approved"
  | "source-removed";

export const STATEMENT_STATUS_LABEL: Record<StatementStatusKey, string> = {
  "source-added": "Source added",
  "password-required": "Password required",
  unlocked: "Unlocked",
  malformed: "Malformed source",
  "needs-review": "Needs review",
  "incomplete-extraction": "Incomplete extraction",
  "partially-reviewed": "Partially reviewed",
  approved: "Approved",
  "source-removed": "Source removed",
};

/** Derive a card status from persisted data; session hints refine unlocked/malformed. */
export function statementStatus(
  statement: Statement,
  session?: { unlocked?: boolean; malformed?: boolean; passwordRequired?: boolean },
): StatementStatusKey {
  if (statement.sourceDeletedAt) return "source-removed";
  if (session?.malformed) return "malformed";
  if (session?.passwordRequired) return "password-required";
  const lines = statement.lines;
  const hasImportedDecision = lines.some((line) => line.decision === "imported");
  const hasIgnoredDecision = lines.some((line) => line.decision === "ignored");
  const hasNoDecision = lines.some((line) => line.decision === null || line.decision === undefined);
  if (lines.length > 0) {
    if (hasImportedDecision && !hasIgnoredDecision && lines.every((line) => line.decision === "imported"))
      return "approved";
    if (hasIgnoredDecision && lines.every((line) => line.decision === "ignored"))
      return "needs-review";
    if (hasImportedDecision || hasIgnoredDecision) return "partially-reviewed";
    if (!hasNoDecision && lines.every((line) => line.decision === null)) return "needs-review";
    return "needs-review";
  }
  // Extraction saved but no transaction lines were found.
  if (statement.metadata) return "incomplete-extraction";
  // Unlocked this session but extraction not saved yet.
  if (session?.unlocked) return "unlocked";
  return "source-added";
}

export type StatementPeriod = { start: string | null; end: string | null };

export function statementPeriod(statement: Statement): StatementPeriod {
  return {
    start: statement.metadata?.periodStart ?? null,
    end: statement.metadata?.periodEnd ?? null,
  };
}

export const paymentMethods: readonly PaymentMethod[] = [
  "cash",
  "upi",
  "card",
  "netBanking",
  "wallet",
  "other",
];

/** Backend blocks these descriptions; route them to specialized workflows instead. */
export const specializedLinePattern =
  /\b(?:card\s+payment|payment\s+received|payment\s+thank|autopay|auto\s*debit|emi|instal+ment|transfer\s+to|transfer\s+from|cash\s+withdrawal|loan\s+repayment)\b/i;

export function requiresSpecializedWorkflow(description: string): boolean {
  return specializedLinePattern.test(description);
}

export function defaultTypeForLine(isCredit: boolean): StatementLineType {
  return isCredit ? "income" : "expense";
}

export function typeAllowedForDirection(type: StatementLineType, isCredit: boolean): boolean {
  return isCredit
    ? type === "income" || type === "refund" || type === "interest" || type === "dividend"
    : type === "expense" || type === "taxAndFee";
}
