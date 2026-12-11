import { z } from "zod";
import { duplicateTokenSchema } from "./import-duplicate-review";
import { isLocalDate } from "@/domain/dates";
import { emailTransactionTypes } from "@/domain/import/emailTransaction";

const entityId = z
  .string()
  .min(1)
  .max(512)
  .regex(/^[^\u0000]*$/);
const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .regex(/^[^\u0000]*$/);
const date = z.string().refine((value) => isLocalDate(value) && !value.startsWith("0000-"));
const time = z.iso.time({ precision: -1 }).or(z.iso.time({ precision: 0 }));
const paymentMethod = z.enum(["cash", "upi", "card", "netBanking", "wallet", "other"]);
const type = z.enum(emailTransactionTypes);
const amount = z.int().positive();
const money = z.object({
  currency: z.string().nullable(),
  decimal: z.string(),
  paise: z.int().nullable(),
  negative: z.boolean(),
});

export const emailExtraction = z.object({
  parser: z.enum(["hdfc", "icici", "sbi", "general"]),
  money: money.nullable(),
  billingPaise: amount.nullable(),
  direction: z.enum(["debit", "credit", "refund", "other"]).nullable(),
  type: type.nullable(),
  localDate: date.nullable(),
  time: time.nullable(),
  inferredTimeZone: z.boolean(),
  inferredYear: z.boolean(),
  merchant: text(100).nullable(),
  identifiers: z.array(
    z.object({
      kind: z.enum(["bank", "creditCard", "card"]),
      lastFour: z.string().regex(/^\d{4}$/),
    }),
  ),
  paymentMethod: paymentMethod.nullable(),
  reference: text(64).nullable(),
  referenceKind: z.enum(["network", "transaction", "authorization"]).nullable(),
  available: money.nullable(),
  description: text(500).nullable(),
  restriction: z.enum(["specialized", "unsuccessful"]).nullable(),
});

export const emailDraft = z.strictObject({
  amountMinor: amount.nullable(),
  type: type.nullable(),
  localDate: date.nullable(),
  time: time.nullable(),
  merchantName: text(100),
  note: text(500),
  accountId: entityId.nullable(),
  categoryId: entityId.nullable(),
  paymentMethod: paymentMethod.nullable(),
});

const candidateVersion = { id: z.uuid(), version: z.uuid() };
export const reviewInput = z.discriminatedUnion("operation", [
  z.strictObject({ operation: z.literal("save"), ...candidateVersion, draft: emailDraft }),
  z.strictObject({ operation: z.literal("ignore"), ...candidateVersion }),
  z.strictObject({
    operation: z.literal("approve"),
    candidates: z
      .array(
        z.strictObject({
          ...candidateVersion,
          duplicateToken: duplicateTokenSchema.optional(),
          linkTransactionId: entityId.optional(),
        }),
      )
      .min(1)
      .max(20),
  }),
]);

export const emailReviewStatus = z.enum([
  "pending",
  "incomplete",
  "possible_duplicate",
  "duplicate",
  "imported",
  "ignored",
  "failed",
]);
export const emailReview = z.object({
  ...candidateVersion,
  sender: z.string(),
  subject: z.string(),
  receivedAt: z.iso.datetime(),
  sourceFormat: z.enum(["plain", "html"]).nullable(),
  status: emailReviewStatus,
  linkedExisting: z.boolean().optional(),
  extraction: emailExtraction.nullable(),
  draft: emailDraft,
  confirmed: z.boolean(),
  problem: z.string().nullable(),
  accountSuggestion: z.enum(["rule", "identifier", "history", "ambiguous"]).nullable(),
  categorySuggestion: z.enum(["history", "name"]).nullable(),
  matches: z.array(
    z.object({
      id: entityId,
      amountMinor: amount,
      localDate: date,
      name: z.string(),
      imported: z.boolean(),
      linkable: z.boolean().optional(),
    }),
  ),
  duplicateToken: z.string().nullable(),
  matchCount: z.int().nonnegative(),
  transactionId: entityId.nullable(),
  canApprove: z.boolean(),
});

export const emailReviews = z.object({
  reviews: z.array(emailReview),
  accounts: z.array(
    z.object({
      id: entityId,
      name: z.string(),
      type: z.enum(["bank", "creditCard"]),
      lastFourDigits: z.string().optional(),
      methods: z.array(paymentMethod),
    }),
  ),
  categories: z.array(z.object({ id: entityId, name: z.string() })),
  more: z.boolean(),
});

export const reviewResult = z.object({
  outcomes: z.array(
    z.object({
      id: z.uuid(),
      status: z.enum(["saved", "ignored", "imported", "failed"]),
      message: z.string().optional(),
      transactionId: entityId.optional(),
    }),
  ),
});

export type EmailDraft = z.infer<typeof emailDraft>;
export type EmailExtraction = z.infer<typeof emailExtraction>;
export type EmailReview = z.infer<typeof emailReview>;
export type EmailReviews = z.infer<typeof emailReviews>;
export type ReviewInput = z.infer<typeof reviewInput>;
export type ReviewOutcome = z.infer<typeof reviewResult>["outcomes"][number];

/** B4.4a unified cross-source reconciliation classification (mirrors backend `reconciliation.ts`). */
export const reconciliationClass = z.enum([
  "new-transaction",
  "already-recorded",
  "exact-source-duplicate",
  "probable-financial-duplicate",
  "ambiguous-match",
  "balance-discrepancy",
  "requires-specialized-workflow",
  "successfully-reconciled",
]);
export type ReconciliationClass = z.infer<typeof reconciliationClass>;
export const RECONCILIATION_LABEL: Record<ReconciliationClass, string> = {
  "new-transaction": "New transaction",
  "already-recorded": "Already recorded",
  "exact-source-duplicate": "Exact source duplicate",
  "probable-financial-duplicate": "Possible duplicate",
  "ambiguous-match": "Ambiguous match",
  "balance-discrepancy": "Balance discrepancy",
  "requires-specialized-workflow": "Requires specialized workflow",
  "successfully-reconciled": "Successfully reconciled",
};
