import { z } from "zod";
import { verificationConfig } from "./gmail-verification";

const origin = z.url().refine((value) => {
  const url = new URL(value);
  return (
    value === url.origin &&
    (url.protocol === "https:" || (url.protocol === "http:" && url.hostname === "localhost"))
  );
});
const secret = z.string().min(32);
const key = z
  .string()
  .refine(
    (value) => /^[A-Za-z0-9_-]{43}$/.test(value) && Buffer.from(value, "base64url").length === 32,
  );
const connection = z
  .url()
  .refine((value) => ["postgres:", "postgresql:"].includes(new URL(value).protocol));
const schema = z
  .object({
    APP_ORIGIN: origin,
    BETTER_AUTH_URL: origin,
    BETTER_AUTH_SECRET: secret,
    GOOGLE_CLIENT_ID: z.string().min(1),
    GOOGLE_CLIENT_SECRET: z.string().min(1),
    GUEST_RECOVERY_HMAC_KEY: key,
    VAULT_DATABASE_URL: connection,
    AUTH_DATABASE_URL: connection,
    PANAM_DATABASE_URL: connection,
    AWS_ENDPOINT_URL_S3: z.url(),
    AWS_REGION: z.string().min(1),
    AWS_ACCESS_KEY_ID: z.string().min(1),
    AWS_SECRET_ACCESS_KEY: z.string().min(1),
    PANAM_GMAIL_VERIFICATION: verificationConfig.optional(),
    PANAM_BACKEND_CONTAINMENT: z.enum(["true", "false"]).optional(),
    PANAM_PRIVATE_BUCKET: z.string().min(1),
    VAULT_KEYS_JSON: z.string(),
    VAULT_ACTIVE_KEY_ID: z.string().min(1),
  })
  .refine((value) => value.APP_ORIGIN === value.BETTER_AUTH_URL, { path: ["BETTER_AUTH_URL"] });

export function backendEnvironment(input: Record<string, string | undefined>) {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    throw new Error(
      `Invalid B1 environment fields: ${parsed.error.issues.map((issue) => issue.path.join(".")).join(", ")}`,
    );
  }
  const env = parsed.data;
  const app = new URL(env.PANAM_DATABASE_URL);
  const auth = new URL(env.AUTH_DATABASE_URL);
  const vault = new URL(env.VAULT_DATABASE_URL);
  if (
    !app.pathname.startsWith("/panam_b1_") ||
    app.username !== "panam_b1_app" ||
    auth.username !== "panam_b1_auth" ||
    vault.username !== "panam_b1_vault" ||
    [auth, vault].some((url) => url.host !== app.host || url.pathname !== app.pathname)
  ) {
    throw new Error(
      "B1 requires three dedicated runtime roles on the same isolated panam_b1_* database.",
    );
  }
  let keys: Record<string, string>;
  try {
    keys = z.record(z.string(), key).parse(JSON.parse(env.VAULT_KEYS_JSON));
    if (!Object.hasOwn(keys, env.VAULT_ACTIVE_KEY_ID)) throw new Error();
  } catch {
    throw new Error("Invalid VAULT_KEYS_JSON or VAULT_ACTIVE_KEY_ID.");
  }
  const containment = parsed.data.PANAM_BACKEND_CONTAINMENT;
  if (containment !== undefined && containment !== "true" && containment !== "false")
    throw new Error("Invalid PANAM_BACKEND_CONTAINMENT; expected true or false.");
  return { ...env, keys, PANAM_BACKEND_CONTAINMENT: containment === "true" };
}

export type BackendEnvironment = ReturnType<typeof backendEnvironment>;
