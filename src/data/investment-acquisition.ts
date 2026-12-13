import { z } from "zod";

import { isLocalDate } from "@/domain/dates";
import { normalizeInvestmentDecimal } from "@/domain/investment-decimal";
import { summarizeInvestmentAcquisition } from "@/domain/services/investment-lots";

const decimal = z.string().refine((value) => {
  const normalized = normalizeInvestmentDecimal(value);
  return normalized.ok && normalized.value === value;
}, "Expected a canonical investment decimal.");
const paise = z.number().int().nonnegative();

export const investmentLotSchema = z.strictObject({
  id: z.string().min(1),
  acquiredOn: z
    .string()
    .refine(
      (value) => value.length === 10 && !value.startsWith("0000") && isLocalDate(value),
      "Invalid acquisition date.",
    ),
  quantity: decimal.exactOptional(),
  unitPriceDecimal: decimal.exactOptional(),
  grossAmountMinor: paise.exactOptional(),
  confirmedGrossAmountMinor: paise.exactOptional(),
  sourceEvidence: z
    .string()
    .refine((value) => value.trim().length > 0)
    .exactOptional(),
  purchase: z
    .union([
      z.strictObject({ kind: z.literal("historical") }),
      z.strictObject({ kind: z.enum(["funded", "linked"]), transactionId: z.string().min(1) }),
    ])
    .exactOptional(),
  directCharges: z
    .strictObject({
      complete: z.boolean(),
      items: z.array(
        z.strictObject({
          description: z.string().refine((value) => value.trim().length > 0),
          amountMinor: paise,
        }),
      ),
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
