/** Optional local Google identity profile; NOT trusted auth/session/sync. */
import { hostedIntegrationsDisabled } from "@/lib/hosted-integrations";
import { secretsService } from "@/data/secrets/aes";
import type { RepoContext } from "@/data/repositories/run";
import { googleClientId, loadGoogleIdentityServices, type GoogleGlobal } from "./google";

export const GOOGLE_IDENTITY_SCOPE = "openid email profile";
export const GOOGLE_IDENTITY_ERROR =
  "Google sign-in cancelled, expired, or invalid; local data unchanged.";

export type GoogleIdentity = {
  sub: string;
  name: string;
  email: string;
  picture?: string;
  emailVerified?: boolean;
};

type GoogleCredentialResponse = { credential?: string };
type GoogleIdentityConsumer = {
  id: number;
  ctx: RepoContext;
  onSignedIn: (identity: GoogleIdentity) => void | Promise<void>;
  onError: (message: string) => void;
  isActive: () => boolean;
};

const identityConsumers = new Map<number, GoogleIdentityConsumer>();
let nextConsumerId = 0;
let identityInitializationPromise: Promise<void> | null = null;
let initializedClientId: string | null = null;

export function hasGoogleIdentityConfiguration(): boolean {
  return googleClientId().trim().length > 0;
}

export async function connectGoogleIdentity(
  ctx: RepoContext,
  credential: string,
): Promise<GoogleIdentity> {
  // Unverified claims populate a local display profile only; never authorization.
  const claims = parseLocalGoogleClaims(credential);
  if (!claims) {
    throw new Error("Google identity response invalid; no local profile changed.");
  }
  // secretsService owns its own transaction; async encryption stays outside Dexie.
  const saved = await secretsService(ctx).set({
    kind: "oauth",
    refId: "google-identity",
    plaintext: JSON.stringify(claims),
  });
  if (!saved.ok) throw new Error("Google identity could not be saved locally.");
  return claims;
}

export async function getGoogleIdentity(ctx: RepoContext): Promise<GoogleIdentity | null> {
  if (hostedIntegrationsDisabled) return null;
  const records = await secretsService(ctx).listByKind("oauth");
  const record = records.find((item) => item.refId === "google-identity");
  if (!record) return null;

  const secret = await secretsService(ctx).get(record.id);
  if (!secret.ok) return null;
  try {
    const parsed = JSON.parse(secret.value) as Partial<GoogleIdentity>;
    return typeof parsed.sub === "string" &&
      typeof parsed.name === "string" &&
      typeof parsed.email === "string"
      ? { ...parsed, sub: parsed.sub, name: parsed.name, email: parsed.email }
      : null;
  } catch {
    return null;
  }
}

export async function disconnectGoogleIdentity(ctx: RepoContext): Promise<void> {
  const records = await secretsService(ctx).listByKind("oauth");
  const google = records.find((item) => item.refId === "google-identity");
  if (!google) return;
  await secretsService(ctx).remove(google.id);
  if (!hostedIntegrationsDisabled && typeof window !== "undefined") {
    const accounts = (window as unknown as { google?: GoogleGlobal }).google?.accounts;
    accounts?.id?.disableAutoSelect();
  }
}

/** Register a consumer without touching GIS's single global credential callback. */
export function registerGoogleIdentityConsumer(
  consumer: Omit<GoogleIdentityConsumer, "id">,
): () => void {
  const id = ++nextConsumerId;
  const registered = { ...consumer, id };
  identityConsumers.set(id, registered);
  return () => {
    if (identityConsumers.get(id) === registered) identityConsumers.delete(id);
  };
}

/** Initialize GIS exactly once per browser module; concurrent callers share the promise. */
export async function ensureGoogleIdentityInitialized(): Promise<void> {
  const clientId = googleClientId();
  if (!clientId) throw new Error("Google sign-in is not configured.");
  if (initializedClientId === clientId) return;
  if (identityInitializationPromise) return identityInitializationPromise;

  const initialization = (async () => {
    await loadGoogleIdentityServices();
    const id = (window as unknown as { google?: GoogleGlobal }).google?.accounts?.id;
    if (!id) throw new Error("Google Identity Services unavailable.");

    // This stable dispatcher is installed once. Per-consumer callbacks live in the registry.
    id.initialize({
      client_id: clientId,
      scope: GOOGLE_IDENTITY_SCOPE,
      callback: dispatchGoogleCredential,
      auto_select: false,
      cancel_on_tap_outside: true,
    });
    initializedClientId = clientId;
  })();

  identityInitializationPromise = initialization;
  try {
    await initialization;
  } catch (error) {
    if (identityInitializationPromise === initialization) identityInitializationPromise = null;
    throw error;
  } finally {
    if (identityInitializationPromise === initialization) identityInitializationPromise = null;
  }
}

/** Render an official GIS button; never calls google.accounts.id.initialize. */
export async function renderGoogleIdentityButton(
  element: HTMLElement,
  onError: (message: string) => void,
  isActive: () => boolean = () => true,
  width = googleButtonWidth(element.clientWidth),
): Promise<void> {
  if (!hasGoogleIdentityConfiguration()) {
    onError("Google sign-in is not configured; use Continue without an account.");
    return;
  }
  try {
    await ensureGoogleIdentityInitialized();
    if (!isActive() || !element.isConnected) return;
    const id = (window as unknown as { google?: GoogleGlobal }).google?.accounts?.id;
    if (!id) throw new Error("Google Identity Services unavailable.");
    element.replaceChildren();
    id.renderButton(element, {
      type: "standard",
      theme: "outline",
      size: "large",
      text: "signin_with",
      shape: "rectangular",
      width: googleButtonWidth(width),
    });
  } catch {
    if (isActive()) {
      onError("Google sign-in network/configuration error; local sign-in remains available.");
    }
  }
}

function googleButtonWidth(availableWidth: number): number {
  return Math.min(400, Math.max(1, Math.floor(availableWidth || 320)));
}

async function dispatchGoogleCredential(response: GoogleCredentialResponse): Promise<void> {
  const recipients = [...identityConsumers.values()].filter((consumer) => consumer.isActive());
  if (!recipients.length) return;

  if (!response.credential) {
    recipients.forEach((consumer) => notifyError(consumer, GOOGLE_IDENTITY_ERROR));
    return;
  }

  // Persist once, then dispatch to every still-active consumer; no callback captures GIS init.
  const ctx = recipients[recipients.length - 1]!.ctx;
  let identity: GoogleIdentity;
  try {
    identity = await connectGoogleIdentity(ctx, response.credential);
  } catch {
    recipients.forEach((consumer) => notifyError(consumer, GOOGLE_IDENTITY_ERROR));
    return;
  }

  await Promise.all(
    recipients.map(async (consumer) => {
      if (!identityConsumers.has(consumer.id) || !consumer.isActive()) return;
      try {
        await consumer.onSignedIn(identity);
      } catch {
        notifyError(consumer, "Google sign-in completed, but the local action could not finish.");
      }
    }),
  );
}

function notifyError(consumer: GoogleIdentityConsumer, message: string): void {
  if (!identityConsumers.has(consumer.id) || !consumer.isActive()) return;
  try {
    consumer.onError(message);
  } catch {
    // Consumer error rendering must not break other consumers or GIS.
  }
}

function parseLocalGoogleClaims(token: string): GoogleIdentity | null {
  try {
    const payload = token.split(".")[1];
    if (!payload) return null;
    const json = atob(
      payload
        .replace(/-/g, "+")
        .replace(/_/g, "/")
        .padEnd(Math.ceil(payload.length / 4) * 4, "="),
    );
    const value = JSON.parse(json) as Record<string, unknown>;
    if (
      typeof value.sub !== "string" ||
      typeof value.name !== "string" ||
      typeof value.email !== "string"
    ) {
      return null;
    }
    return {
      sub: value.sub,
      name: value.name,
      email: value.email,
      ...(typeof value.picture === "string" ? { picture: value.picture } : {}),
      ...(typeof value.email_verified === "boolean" ? { emailVerified: value.email_verified } : {}),
    };
  } catch {
    return null;
  }
}
