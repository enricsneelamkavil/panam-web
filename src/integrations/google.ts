/** Google Identity Services browser-token model; optional, no secret, no refresh token. */
import { requireHostedIntegrations, hostedIntegrationsDisabled } from "@/lib/hosted-integrations";
import { z } from "zod";
import { secretsService } from "@/data/secrets/aes";
import { runUnitOfWork } from "@/data/repositories/unit-of-work";
import type { RepoContext } from "@/data/repositories/run";

export const GOOGLE_GIS_URL = "https://accounts.google.com/gsi/client";
export const GOOGLE_BASE_SCOPES = ["openid", "email", "profile"] as const;
export const GOOGLE_GMAIL_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";
export const GOOGLE_DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.appdata";
export const GOOGLE_SCOPES = [
  ...GOOGLE_BASE_SCOPES,
  GOOGLE_GMAIL_SCOPE,
  GOOGLE_DRIVE_SCOPE,
] as const;
const tokenSchema = z.strictObject({
  accessToken: z.string().min(1),
  expiresAt: z.number().int(),
  scope: z.string(),
  tokenType: z.string(),
  secretId: z.string().optional(),
});
export type GoogleToken = z.infer<typeof tokenSchema>;
export type GoogleConnectionErrorKind =
  | "missing-configuration"
  | "not-connected"
  | "permission"
  | "network"
  | "expired"
  | "reauthorization-required";
export class GoogleConnectionError extends Error {
  constructor(
    readonly kind: GoogleConnectionErrorKind,
    message: string,
  ) {
    super(message);
    this.name = "GoogleConnectionError";
  }
}
type GisTokenResponse = {
  access_token?: string;
  expires_in?: number;
  scope?: string;
  token_type?: string;
  error?: string;
};
type GisTokenClient = { requestAccessToken(input: { prompt?: string }): void };
type GoogleGlobal = {
  accounts?: {
    id?: {
      initialize(config: unknown): void;
      renderButton(element: HTMLElement, options: unknown): void;
      prompt(): void;
      disableAutoSelect(): void;
    };
    oauth2?: {
      initTokenClient(config: {
        client_id: string;
        scope: string;
        callback: (response: GisTokenResponse) => void;
        error_callback?: (error: unknown) => void;
      }): GisTokenClient;
      revoke(token: string, callback?: () => void): void;
    };
  };
};

export function googleClientId(): string {
  return hostedIntegrationsDisabled ? "" : (process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID?.trim() ?? "");
}
export function hasGoogleConfiguration(): boolean {
  return googleClientId().length > 0;
}
let gisScriptPromise: Promise<void> | null = null;
export async function loadGoogleIdentityServices(): Promise<void> {
  requireHostedIntegrations();
  if (typeof window === "undefined")
    throw new GoogleConnectionError("not-connected", "Google requires a browser.");
  const google = (window as unknown as { google?: GoogleGlobal }).google;
  if (google?.accounts?.id || google?.accounts?.oauth2) return;
  if (gisScriptPromise) return gisScriptPromise;
  const existing = document.getElementById("google-identity-services") as HTMLScriptElement | null;
  const loading = new Promise<void>((resolve, reject) => {
    const fail = () =>
      reject(new GoogleConnectionError("network", "Could not load Google Identity Services."));
    const loaded = () => {
      const current = (window as unknown as { google?: GoogleGlobal }).google;
      if (current?.accounts?.id || current?.accounts?.oauth2) resolve();
      else fail();
    };
    if (existing) {
      existing.addEventListener("load", loaded, { once: true });
      existing.addEventListener("error", fail, { once: true });
      queueMicrotask(loaded);
      return;
    }
    const script = document.createElement("script");
    script.id = "google-identity-services";
    script.src = GOOGLE_GIS_URL;
    script.async = true;
    script.defer = true;
    script.onload = loaded;
    script.onerror = fail;
    document.head.appendChild(script);
  }).finally(() => {
    gisScriptPromise = null;
  });
  gisScriptPromise = loading;
  return loading; // assigned before returning; concurrent callers share one load
}
export async function connectGoogle(
  ctx: RepoContext,
  scopes: readonly string[] = GOOGLE_SCOPES,
  prompt = "",
): Promise<GoogleToken> {
  if (!hasGoogleConfiguration())
    throw new GoogleConnectionError(
      "missing-configuration",
      "Set public NEXT_PUBLIC_GOOGLE_CLIENT_ID; no client secret.",
    );
  await loadGoogleIdentityServices();
  const google = (window as unknown as { google?: GoogleGlobal }).google;
  const oauth = google?.accounts?.oauth2;
  if (!oauth)
    throw new GoogleConnectionError("not-connected", "Google Identity Services unavailable.");
  const response = await new Promise<GisTokenResponse>((resolve, reject) => {
    const client = oauth.initTokenClient({
      client_id: googleClientId(),
      scope: scopes.join(" "),
      callback: (token) => resolve(token),
      error_callback: () =>
        reject(
          new GoogleConnectionError(
            "permission",
            "Google authorization failed/cancelled; reauthorize. No token shown.",
          ),
        ),
    });
    try {
      client.requestAccessToken({ prompt });
    } catch {
      reject(new GoogleConnectionError("network", "Google authorization could not start."));
    }
  });
  if (response.error || !response.access_token)
    throw new GoogleConnectionError(
      "permission",
      "Google permission denied or authorization incomplete.",
    );
  const token: GoogleToken = {
    accessToken: response.access_token,
    expiresAt: Date.now() + (response.expires_in ?? 3600) * 1000,
    scope: response.scope ?? scopes.join(" "),
    tokenType: response.token_type ?? "Bearer",
  };
  const saved = await secretsService(ctx).set({
    kind: "oauth",
    refId: "google",
    plaintext: JSON.stringify(token),
  });
  if (!saved.ok) throw new Error(saved.error.message);
  return { ...token, secretId: saved.value.id };
}
export async function reauthorizeGoogle(
  ctx: RepoContext,
  scopes: readonly string[] = GOOGLE_SCOPES,
): Promise<GoogleToken> {
  return connectGoogle(ctx, scopes, "consent");
}
export { type GoogleGlobal };
export async function getValidGoogleToken(
  ctx: RepoContext,
  now = Date.now(),
): Promise<GoogleToken> {
  requireHostedIntegrations();
  const records = await secretsService(ctx).listByKind("oauth");
  const google = records.find((r) => r.refId === "google");
  if (!google) throw new GoogleConnectionError("not-connected", "Google is not connected.");
  const secret = await secretsService(ctx).get(google.id);
  if (!secret.ok)
    throw new GoogleConnectionError(
      "reauthorization-required",
      "Stored authorization cannot be decrypted; reconnect.",
    );
  let parsed: unknown;
  try {
    parsed = JSON.parse(secret.value);
  } catch {
    throw new GoogleConnectionError(
      "reauthorization-required",
      "Stored authorization invalid; reconnect.",
    );
  }
  const token = tokenSchema.safeParse(parsed);
  if (!token.success)
    throw new GoogleConnectionError(
      "reauthorization-required",
      "Stored authorization invalid; reconnect.",
    );
  if (token.data.expiresAt <= now + 5000)
    throw new GoogleConnectionError(
      "expired",
      "Access token expired; reauthorize. No refresh-token support.",
    );
  return { ...token.data, secretId: google.id };
}
export async function disconnectGoogle(ctx: RepoContext): Promise<void> {
  const records = await secretsService(ctx).listByKind("oauth");
  const google = records.find((r) => r.refId === "google");
  let token: string | null = null;
  if (google) {
    const value = await secretsService(ctx).get(google.id);
    if (value.ok) {
      try {
        token = (JSON.parse(value.value) as GoogleToken).accessToken;
      } catch {
        token = null;
      }
    }
  }
  if (!hostedIntegrationsDisabled && typeof window !== "undefined" && token) {
    const google = (window as unknown as { google?: GoogleGlobal }).google;
    google?.accounts?.oauth2?.revoke(token);
  }
  if (google) await runUnitOfWork(ctx, (uow) => secretsService(uow.ctx).remove(google.id));
}
