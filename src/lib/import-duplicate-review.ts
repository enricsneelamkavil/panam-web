import { z } from "zod";

export const duplicateTokenSchema = z.string().regex(/^[a-f0-9]{64}$/);
export const duplicateDecisionSchema = z.strictObject({
  duplicateToken: duplicateTokenSchema,
  linkTransactionId: z.string().min(1).max(512).optional(),
});
export type DuplicateDecision = z.infer<typeof duplicateDecisionSchema>;

export const ledgerDuplicateMatchSchema = z.object({
  id: z.string(),
  amountMinor: z.int().positive(),
  localDate: z.iso.date(),
  name: z.string(),
  linkable: z.boolean(),
});
export const statementMatchesSchema = z.object({
  duplicateToken: duplicateTokenSchema.nullable(),
  matches: z.array(ledgerDuplicateMatchSchema),
});
