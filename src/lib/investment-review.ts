/** B4.3b investment review UI schemas + helpers (mirror B4.3a backend; no model changes). */
import { z } from "zod";

import {
  investmentChargeSchema,
  investmentEvidenceDateSchema,
  investmentPaiseSchema,
} from "@/data/investment-acquisition";
import type { InstrumentType, Investment } from "@/domain/models/entities";

const evidence = z.object({
  origin: z.enum(["extracted", "inferred", "unavailable"]),
  sourceText: z.string().nullable(),
  sourceLine: z.number().int().nullable(),
});
const extractedMoney = z.object({ minor: z.number().int(), source: z.string() }).nullable();
const extractedDecimal = z.object({ value: z.string(), source: z.string() }).nullable();

export const investmentCandidateSchema = z.object({
  kind: z.enum([
    "holding-snapshot",
    "investment-transaction",
    "valuation-update",
    "cash-flow-event",
  ]),
  transactionKind: z
    .enum(["purchase", "sale", "dividend", "charge", "tax", "transfer", "other"])
    .nullable(),
  securityName: z.string().nullable(),
  isin: z.string().nullable(),
  assetType: z.string().nullable(),
  accountMasked: z.string().nullable(),
  quantity: extractedDecimal,
  unitPriceDecimal: extractedDecimal,
  unitPriceMinor: extractedMoney,
  marketValueMinor: extractedMoney,
  amountMinor: extractedMoney,
  cashFlowMinor: extractedMoney,
  date: z.string().nullable(),
  valuationDate: z.string().nullable(),
  sourceText: z.string(),
  sourceLine: z.number().int(),
  provenance: z.record(z.string(), evidence),
  ambiguousMatch: z.boolean(),
  quantityDiscrepancy: z.boolean(),
  possibleDuplicate: z.boolean(),
  sourceProof: z.string().optional(),
  // `match` from backend is advisory; explicit confirmation always required.
  match: z
    .object({
      investment: z.unknown().nullable(),
      similarity: z.number(),
      explicitConfirmationRequired: z.boolean(),
    })
    .optional(),
});
export type InvestmentCandidateView = z.infer<typeof investmentCandidateSchema>;

const existingTransactionId = z.string().trim().min(1).max(255).exactOptional();
const tradeCharges = z.array(investmentChargeSchema).max(50);
const grossSelection = { confirmedGrossAmountMinor: investmentPaiseSchema.exactOptional() };
export const investmentApprovalSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("purchase"),
    directCharges: z.strictObject({ complete: z.boolean(), items: tradeCharges }),
    existingTransactionId,
    ...grossSelection,
  }),
  z.strictObject({
    kind: z.literal("sale"),
    directCharges: tradeCharges,
    chargesComplete: z.literal(true),
    ...grossSelection,
  }),
  z.strictObject({
    kind: z.literal("transfer"),
    destinationId: z.string().trim().min(1).max(255),
  }),
  z.strictObject({
    kind: z.enum(["dividend", "charge", "tax"]),
    grossAmountMinor: investmentPaiseSchema.positive(),
    netAmountMinor: investmentPaiseSchema.positive(),
    withheldAmountMinor: investmentPaiseSchema.exactOptional(),
    reinvestedOn: investmentEvidenceDateSchema.exactOptional(),
    existingTransactionId,
  }),
]);
export type InvestmentApproval = z.infer<typeof investmentApprovalSchema>;

export const investmentLineSchema = z.object({
  id: z.uuid(),
  importId: z.uuid(),
  ordinal: z.number().int(),
  kind: z.enum([
    "holding-snapshot",
    "investment-transaction",
    "valuation-update",
    "cash-flow-event",
  ]),
  fingerprint: z.string(),
  extracted: investmentCandidateSchema.passthrough(),
  confirmed: investmentCandidateSchema.passthrough().nullable(),
  investmentId: z.string().nullable(),
  transactionId: z.string().nullable(),
  decision: z.enum(["applied", "ignored"]).nullable(),
});
export type InvestmentLine = z.infer<typeof investmentLineSchema>;

export const investmentMetadataSchema = z
  .object({
    institution: z.string().nullable().optional(),
    accountMasked: z.string().nullable().optional(),
    periodStart: z.string().nullable().optional(),
    periodEnd: z.string().nullable().optional(),
    valuationDate: z.string().nullable().optional(),
    currency: z.string().nullable().optional(),
    format: z.string().optional(),
  })
  .passthrough();

export const investmentSchema = z.object({
  id: z.uuid(),
  revision: z.uuid(),
  sourceName: z.string(),
  sha256: z.string(),
  metadata: investmentMetadataSchema.nullable(),
  sourceDeletedAt: z.string().nullable(),
  createdAt: z.string(),
  lines: z.array(investmentLineSchema),
});
export type InvestmentImportView = z.infer<typeof investmentSchema>;
export const investmentsSchema = z.object({ imports: z.array(investmentSchema) });

export const investmentUnlockResultSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("unlocked"),
    text: z.string(),
    pageCount: z.number(),
    canRemember: z.boolean().optional(),
    sourceProofs: z.record(z.string(), z.string()).optional(),
    unlockToken: z.string().optional(),
  }),
  z.object({ status: z.literal("password-required") }),
  z.object({ status: z.literal("incorrect-password") }),
  z.object({ status: z.literal("malformed") }),
]);
export type InvestmentUnlockResult = z.infer<typeof investmentUnlockResultSchema>;

export const investmentOutcomeSchema = z.object({
  id: z.uuid(),
  status: z.enum(["applied", "failed"]),
  investmentId: z.string().optional(),
  message: z.string().optional(),
});
export const investmentApproveResultSchema = z.object({
  outcomes: z.array(investmentOutcomeSchema),
});
export type InvestmentOutcome = z.infer<typeof investmentOutcomeSchema>;

export const UNKNOWN = "Unknown";

export const KIND_LABEL: Record<InvestmentCandidateView["kind"], string> = {
  "holding-snapshot": "Holding snapshot",
  "investment-transaction": "Investment transaction",
  "valuation-update": "Valuation update",
  "cash-flow-event": "Cash-flow event",
};

export const TRANSACTION_KIND_LABEL: Record<string, string> = {
  purchase: "Purchase",
  sale: "Sale",
  dividend: "Dividend",
  charge: "Charge",
  tax: "Tax",
  transfer: "Transfer",
  other: "Other",
};

export const ASSET_LABEL: Record<string, string> = {
  mutualFund: "Mutual fund",
  stock: "Stock / equity",
  epf: "EPF",
  gold: "Gold",
  silver: "Silver",
  chitFund: "Chit fund",
  recurringDeposit: "Recurring deposit",
  platinum: "Platinum",
  other: "Other",
};

/** Candidate eligible for valuation approval (existing backend). */
export function canApproveValuation(line: InvestmentLine): boolean {
  if (line.decision) return false;
  const c = line.confirmed ?? line.extracted;
  if (line.kind !== "holding-snapshot" && line.kind !== "valuation-update") return false;
  const mv = c.marketValueMinor?.minor ?? c.amountMinor?.minor ?? null;
  return typeof mv === "number" && mv >= 0;
}

/** Investment matching (advisory reuse; explicit confirmation always required). */
export function matchInvestments(
  candidate: { securityName: string | null; isin: string | null },
  investments: readonly Investment[],
): { investment: Investment | null; similarity: number; ambiguous: boolean } {
  const name = candidate.securityName?.trim().toLowerCase().replace(/\s+/g, " ") ?? "";
  const isin = candidate.isin?.toLowerCase() ?? null;
  if (!name && !isin) return { investment: null, similarity: 0, ambiguous: true };
  const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
  const exact = investments.filter(
    (i) =>
      norm(i.name) === name || (i.upstoxHoldingName ? norm(i.upstoxHoldingName) === name : false),
  );
  if (exact.length === 1) return { investment: exact[0]!, similarity: 1, ambiguous: false };
  if (exact.length > 1) return { investment: null, similarity: 0.5, ambiguous: true };
  if (isin) {
    const byIsin = investments.filter(
      (i) => norm(i.name).includes(isin) || norm(i.upstoxHoldingName ?? "").includes(isin),
    );
    if (byIsin.length === 1) return { investment: byIsin[0]!, similarity: 1, ambiguous: false };
    if (byIsin.length > 1) return { investment: null, similarity: 0.5, ambiguous: true };
  }
  const partial = investments.filter(
    (i) => name.length >= 2 && (norm(i.name).includes(name) || name.includes(norm(i.name))),
  );
  if (partial.length === 1 && !isin)
    return { investment: partial[0]!, similarity: 0.5, ambiguous: true };
  return { investment: null, similarity: 0, ambiguous: true };
}

export type { InstrumentType, Investment };
