import { z } from "zod";

/**
 * Public environment contract. Everything here is inlined into the browser
 * bundle at build time, so it must never contain a secret.
 *
 * Server-only configuration is added in the phase that introduces a server;
 * v1 has none (D-10, D-27).
 */
const publicEnvSchema = z.object({
  NEXT_PUBLIC_APP_NAME: z.string().trim().min(1).default("Panam"),
  NEXT_PUBLIC_GOOGLE_CLIENT_ID: z.string().trim().min(1).optional(),
});

const parsed = publicEnvSchema.safeParse({
  NEXT_PUBLIC_APP_NAME: process.env.NEXT_PUBLIC_APP_NAME,
  NEXT_PUBLIC_GOOGLE_CLIENT_ID: process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID,
});

if (!parsed.success) {
  throw new Error(`Invalid public environment:\n${z.prettifyError(parsed.error)}`);
}

export const env = parsed.data;
