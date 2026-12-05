import { z } from "zod";
import { ruleFields } from "../src/lib/financial-imports";
import { HttpError } from "./auth";

export const verificationConfig = z.union([
  z.literal("locked"),
  z.string().transform((input, context) => {
    const parsed = z.tuple([ruleFields.shape.sender, z.iso.date()]).safeParse(input.split("|"));
    if (!parsed.success) {
      context.addIssue({
        code: "custom",
        message: "Use locked or the approved synthetic mailbox and date.",
      });
      return z.NEVER;
    }
    const [sender, date] = parsed.data;
    const start = new Date(`${date}T00:00:00+05:30`);
    return { sender, date, start, end: new Date(start.getTime() + 86_400_000) };
  }),
]);

const subjects = new Set([
  "Panam B31 Q7K4M2 Transaction",
  "Panam B31 Q7K4M2 Statement",
  "Panam B31 Q7K4M2 Investment",
]);

export type VerificationScope = Exclude<z.infer<typeof verificationConfig>, "locked">;

export function verificationScope(
  config: z.infer<typeof verificationConfig> | undefined,
  email: string,
  now = new Date(),
) {
  if (!config) return undefined;
  if (config === "locked")
    throw new HttpError(403, "Live Gmail fetching is locked pending approval.");
  if (email.toLowerCase() !== config.sender || now < config.start || now >= config.end)
    throw new HttpError(
      403,
      "Live Gmail fetching is restricted to the approved test mailbox and date.",
    );
  return config;
}

export function verifyRule(scope: VerificationScope, sender: string, subject: string) {
  if (sender !== scope.sender || !subjects.has(subject))
    throw new HttpError(
      403,
      "Enable only the approved synthetic sender and exact fixture subjects.",
    );
}

export function verifyWindow(scope: VerificationScope, start: Date, end: Date) {
  if (start < scope.start || end > scope.end || end <= start)
    throw new HttpError(403, "The fetch window is outside the approved synthetic date.");
}
