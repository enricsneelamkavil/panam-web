import { z } from "zod";

export const importKinds = {
  transaction: "Bank or card transactions",
  statement: "Bank or card statements",
  demat: "Demat or investment emails",
};

export const ruleFields = z.object({
  sender: z
    .email()
    .max(254)
    .regex(/^[a-zA-Z0-9._%+@-]+$/)
    .transform((s) => s.toLowerCase()),
  subjectContains: z
    .string()
    .trim()
    .max(200)
    .regex(/^[^\u0000-\u001f]*$/),
  kind: z.enum(["transaction", "statement", "demat"]),
  targetId: z
    .string()
    .min(1)
    .max(512)
    .regex(/^[^\u0000]*$/)
    .nullable(),
  enabled: z.boolean(),
});

export const savedRule = ruleFields.extend({
  id: z.uuid(),
  version: z.uuid(),
  needsRange: z.boolean(),
});

export const runStatus = z.enum([
  "pending",
  "rate_limited",
  "reauthorize",
  "retry",
  "complete",
  "stopped",
]);
export const fetchRun = z.object({
  id: z.uuid(),
  status: runStatus,
  startedAt: z.iso.datetime(),
  finishedAt: z.iso.datetime().nullable(),
  retryAt: z.iso.datetime().nullable(),
  totalRules: z.number(),
  finishedRules: z.number(),
  matched: z.number(),
  staged: z.number(),
  omitted: z.number(),
});

export const importsOverview = z.object({
  connection: z.enum(["connected", "disconnected", "reauthorization_required"]),
  email: z.string(),
  rules: z.array(savedRule),
  targets: z.array(
    z.object({ id: z.string(), name: z.string(), group: z.enum(["account", "investment"]) }),
  ),
  active: fetchRun.nullable(),
  history: z.array(fetchRun),
  moreHistory: z.boolean(),
});

export const runSources = z.object({
  sources: z.array(
    z.object({
      id: z.uuid(),
      sender: z.string(),
      subject: z.string(),
      receivedAt: z.iso.datetime(),
      status: z.literal("staged"),
      contentOmitted: z.boolean(),
      omittedAttachments: z.number(),
      associations: z.array(
        z.object({
          ruleId: z.uuid(),
          kind: ruleFields.shape.kind,
          targetId: z.string().nullable(),
        }),
      ),
      attachments: z.array(z.object({ id: z.uuid(), filename: z.string() })),
    }),
  ),
  more: z.boolean(),
});
