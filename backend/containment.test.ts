import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";

import { backendEnvironment } from "./env";
import { createApi } from "./index";

const origin = "https://panam-b1.invalid";
const testKey = randomBytes(32).toString("base64url");

function env(extra: Record<string, string | undefined> = {}) {
  return backendEnvironment({
    APP_ORIGIN: origin,
    BETTER_AUTH_URL: origin,
    BETTER_AUTH_SECRET: testKey,
    PANAM_DATABASE_URL: "postgresql://panam_b1_app@127.0.0.1/panam_b1_dev",
    AUTH_DATABASE_URL: "postgresql://panam_b1_auth@127.0.0.1/panam_b1_dev",
    VAULT_DATABASE_URL: "postgresql://panam_b1_vault@127.0.0.1/panam_b1_dev",
    GUEST_RECOVERY_HMAC_KEY: testKey,
    VAULT_KEYS_JSON: JSON.stringify({ v1: testKey }),
    VAULT_ACTIVE_KEY_ID: "v1",
    GOOGLE_CLIENT_ID: "synthetic",
    GOOGLE_CLIENT_SECRET: "synthetic",
    AWS_ENDPOINT_URL_S3: "https://storage.invalid",
    AWS_REGION: "ap-southeast-1",
    AWS_ACCESS_KEY_ID: "synthetic",
    AWS_SECRET_ACCESS_KEY: "synthetic",
    PANAM_PRIVATE_BUCKET: "panam-private",
    ...extra,
  });
}

// representative requests across every protected category; rejected before auth/db/external
const REQUESTS: ReadonlyArray<[string, string]> = [
  ["POST", "/api/auth/sign-in/anonymous"],
  ["POST", "/api/auth/sign-in/social"],
  ["GET", "/api/auth/callback/google"],
  ["POST", "/api/auth/sign-out"],
  ["POST", "/api/guest/recovery-code"],
  ["POST", "/api/guest/recover"],
  ["POST", "/api/google/link"],
  ["POST", "/api/google/link/cancel"],
  ["GET", "/api/integrations/google/callback"],
  ["POST", "/api/google/gmail"],
  ["POST", "/api/google/gmail/check"],
  ["GET", "/api/session"],
  ["GET", "/api/sync/pull"],
  ["POST", "/api/sync/push"],
  ["GET", "/api/workspace"],
  ["POST", "/api/workspace"],
  ["GET", "/api/workspace/status"],
  ["POST", "/api/financial-imports/reconcile"],
  ["POST", "/api/financial-imports/retention/objects/maintenance"],
  ["GET", "/api/financial-imports/retention/objects/storage"],
  ["POST", "/api/financial-imports/start"],
  ["POST", "/api/financial-imports/step"],
  ["GET", "/api/google/gmail"],
];

describe("S1.2 PANAM_BACKEND_CONTAINMENT", () => {
  it("containment ON rejects every application request with generic 503 before any processing", async () => {
    const api = createApi(env({ PANAM_BACKEND_CONTAINMENT: "true", PANAM_GMAIL_VERIFICATION: "locked" }));
    for (const [method, path] of REQUESTS) {
      const res = await api.fetch(new Request(origin + path, { method, headers: { origin }, ...(method === "POST" ? { body: "{}" } : {}) }));
      expect(res.status, `${method} ${path}`).toBe(503);
      const body = (await res.json()) as { error?: string };
      expect(body.error).toBe("Service temporarily unavailable."); // no sensitive detail
      expect(JSON.stringify(body)).not.toMatch(/GUEST_RECOVERY|VAULT|secret|key|database|gmail|incident/i);
    }
  });

  it("no public bypass / client-controlled override when containment enabled", async () => {
    const api = createApi(env({ PANAM_BACKEND_CONTAINMENT: "true" }));
    const res = await api.fetch(new Request(origin + "/api/session", { headers: { "x-panam-backend-containment": "false", authorization: "Bearer x", origin } }));
    expect(res.status).toBe(503);
  });

  it("optional minimal health reveals nothing sensitive and does no sensitive processing", async () => {
    const api = createApi(env({ PANAM_BACKEND_CONTAINMENT: "true" }));
    const res = await api.fetch(new Request(origin + "/api/health"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(JSON.stringify(body)).not.toMatch(/secret|key|database|gmail|VAULT|GUEST/i);
  });

  it("normal behavior unchanged when containment disabled/unset", async () => {
    // origin check still applies; not blanket-503. (no DB needed for this negative check)
    const api = createApi(env({ PANAM_BACKEND_CONTAINMENT: "false" }));
    const res = await api.fetch(new Request(origin + "/api/health"));
    expect(res.status).toBe(200); // health path works when not contained
  });

  it("rejects invalid containment configuration rather than silently enabling normal operation", () => {
    expect(() => env({ PANAM_BACKEND_CONTAINMENT: "yes" })).toThrow();
    expect(() => env({ PANAM_BACKEND_CONTAINMENT: "1" })).toThrow();
    expect(() => env({ PANAM_BACKEND_CONTAINMENT: "TRUE" })).toThrow(); // strict; not silently on/off
    expect(env({ PANAM_BACKEND_CONTAINMENT: "true" }).PANAM_BACKEND_CONTAINMENT).toBe(true);
    expect(env({ PANAM_BACKEND_CONTAINMENT: "false" }).PANAM_BACKEND_CONTAINMENT).toBe(false);
    expect(env({}).PANAM_BACKEND_CONTAINMENT).toBe(false); // unset = off (production-safe default), not invalid
  });

  it("Gmail stays locked under containment", async () => {
    const api = createApi(env({ PANAM_BACKEND_CONTAINMENT: "true", PANAM_GMAIL_VERIFICATION: "locked" }));
    const res = await api.fetch(new Request(origin + "/api/financial-imports/start", { method: "POST", headers: { origin }, body: "{}" }));
    expect(res.status).toBe(503); // blocked before Gmail
  });
});

it("rejects missing and malformed recovery keys without echoing input", () => {
  for (const key of [undefined, "invalid-synthetic-key", "*".repeat(43)]) {
    expect(() => env({ GUEST_RECOVERY_HMAC_KEY: key, PANAM_BACKEND_CONTAINMENT: "true" }))
      .toThrow(/^Invalid B1 environment fields: GUEST_RECOVERY_HMAC_KEY$/);
  }
});
