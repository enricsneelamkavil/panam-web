import { defineConfig } from "@neon/config/v1";

const names = [
  "APP_ORIGIN",
  "BETTER_AUTH_URL",
  "BETTER_AUTH_SECRET",
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "GUEST_RECOVERY_HMAC_KEY",
  "PANAM_DATABASE_URL",
  "AUTH_DATABASE_URL",
  "VAULT_DATABASE_URL",
  "VAULT_KEYS_JSON",
  "VAULT_ACTIVE_KEY_ID",
  "PANAM_PRIVATE_BUCKET",
  "PANAM_GMAIL_VERIFICATION",
  "PANAM_BACKEND_CONTAINMENT",
] as const;

export default defineConfig({
  buckets: { "panam-private": { access: "private" } },
  functions: {
    panamb1: {
      name: "Panam B1 API",
      source: "backend/index.ts",
      env: Object.fromEntries(
        names.map((name) => [name, { value: process.env[name], required: true }]),
      ),
    },
  },
});
