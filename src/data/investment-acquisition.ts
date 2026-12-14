import { z } from "zod";

import { isLocalDate } from "@/domain/dates";
import { normalizeInvestmentDecimal } from "@/domain/investment-decimal";
import { summarizeInvestmentAcquisition } from "@/domain/services/investment-lots";

export const investmentDecimalSchema = z.string().refine((value) => {
  const normalized = normalizeInvestmentDecimal(value);
  return normalized.ok && normalized.value === value;
}, "Expected a canonical investment decimal.");
export const investmentPaiseSchema = z.number().int().nonnegative();
export const investmentEvidenceDateSchema = z
  .string()
  .refine(
    (value) => !value.startsWith("0000") && isLocalDate(value),
    "Invalid investment evidence date.",
  );
export const investmentChargeSchema = z.strictObject({
  description: z.string().refine((value) => value.trim().length > 0),
  amountMinor: investmentPaiseSchema,
});

export const investmentLotSchema = z.strictObject({
  id: z.string().min(1),
  acquiredOn: investmentEvidenceDateSchema,
  quantity: investmentDecimalSchema.exactOptional(),
  unitPriceDecimal: investmentDecimalSchema.exactOptional(),
  grossAmountMinor: investmentPaiseSchema.exactOptional(),
  confirmedGrossAmountMinor: investmentPaiseSchema.exactOptional(),
  sourceEvidence: z
    .string()
    .refine((value) => value.trim().length > 0)
    .exactOptional(),
  reinvestmentFrom: z.string().min(1).exactOptional(),
  purchase: z
    .union([
      z.strictObject({ kind: z.literal("historical") }),
      z.strictObject({ kind: z.enum(["funded", "linked"]), transactionId: z.string().min(1) }),
    ])
    .exactOptional(),
  directCharges: z
    .strictObject({
      complete: z.boolean(),
      items: z.array(investmentChargeSchema),
    })
    .exactOptional(),
});

/** Shared by local writes, native backups, publication, and sync records. */
export const investmentAcquisitionSchema = z
  .strictObject({
    lots: z.array(investmentLotSchema),
    quantityComplete: z.boolean(),
    costComplete: z.boolean(),
  })
  .superRefine((acquisition, ctx) => {
    const result = summarizeInvestmentAcquisition(acquisition);
    if (!result.ok) {
      ctx.addIssue({ code: "custom", message: result.error.message, path: ["lots"] });
    }
  });
