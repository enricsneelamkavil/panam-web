/** Optional local Google identity profile; NOT trusted auth/session/sync. */
import { secretsService } from "@/data/secrets/aes";
import { runUnitOfWork } from "@/data/repositories/unit-of-work";
import type { RepoContext } from "@/data/repositories/run";
import { googleClientId, loadGoogleIdentityServices, type GoogleGlobal } from "./google";

export const GOOGLE_IDENTITY_SCOPE = "openid email profile";
export type GoogleIdentity = { sub: string; name: string; email: string; picture?: string; emailVerified?: boolean };
type GoogleCredentialResponse = { credential?: string };

export function hasGoogleIdentityConfiguration(): boolean { return googleClientId().trim().length > 0; }

export async function connectGoogleIdentity(ctx: RepoContext, credential: string): Promise<GoogleIdentity> {
  // Unverified claims are used only to populate a local display profile; never authorization.
  const claims = parseLocalGoogleClaims(credential); if (!claims) throw new Error("Google identity response invalid; no local profile changed.");
  await runUnitOfWork(ctx, (uow) => secretsService(uow.ctx).set({ kind: "oauth", refId: "google-identity", plaintext: JSON.stringify(claims) }));
  return claims;
}

export async function getGoogleIdentity(ctx: RepoContext): Promise<GoogleIdentity | null> {
  const records = await secretsService(ctx).listByKind("oauth"); const record = records.find((item) => item.refId === "google-identity"); if (!record) return null;
  const secret = await secretsService(ctx).get(record.id); if (!secret.ok) return null; try { const parsed = JSON.parse(secret.value) as Partial<GoogleIdentity>; return typeof parsed.sub === "string" && typeof parsed.name === "string" && typeof parsed.email === "string" ? { ...(parsed as GoogleIdentity) } : null; } catch { return null; }
}

export async function disconnectGoogleIdentity(ctx: RepoContext): Promise<void> {
  const records = await secretsService(ctx).listByKind("oauth"); const google = records.find((item) => item.refId === "google-identity"); if (!google) return;
  await runUnitOfWork(ctx, (uow) => secretsService(uow.ctx).remove(google.id));
  if (typeof window !== "undefined") { const accounts = (window as unknown as { google?: GoogleGlobal }).google?.accounts; accounts?.id?.disableAutoSelect(); }
}

export async function renderGoogleIdentityButton(ctx: RepoContext, element: HTMLElement, onSignedIn: (identity: GoogleIdentity) => void | Promise<void>, onError: (message: string) => void): Promise<void> {
  if (!hasGoogleIdentityConfiguration()) { onError("Google sign-in is not configured; use Continue without an account."); return; }
  try {
    await loadGoogleIdentityServices(); const google = (window as unknown as { google?: GoogleGlobal }).google; const id = google?.accounts?.id; if (!id) throw new Error("Google Identity Services unavailable.");
    id.initialize({ client_id: googleClientId(), scope: GOOGLE_IDENTITY_SCOPE, callback: async (response: GoogleCredentialResponse) => { try { if (!response.credential) throw new Error("cancelled"); const identity = await connectGoogleIdentity(ctx, response.credential); await onSignedIn(identity); } catch { onError("Google sign-in cancelled, expired, or invalid; local data unchanged."); } }, auto_select: false, cancel_on_tap_outside: true });
    id.renderButton(element, { type: "standard", theme: "outline", size: "large", text: "signin_with", shape: "rectangular", width: element.clientWidth || 320 });
  } catch { onError("Google sign-in network/configuration error; local sign-in remains available."); }
}

function parseLocalGoogleClaims(token: string): GoogleIdentity | null {
  try { const payload = token.split(".")[1]; if (!payload) return null; const json = atob(payload.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(payload.length / 4) * 4, "=")); const value = JSON.parse(json) as Record<string, unknown>; if (typeof value.sub !== "string" || typeof value.name !== "string" || typeof value.email !== "string") return null; return { sub: value.sub, name: value.name, email: value.email, ...(typeof value.picture === "string" ? { picture: value.picture } : {}), ...(typeof value.email_verified === "boolean" ? { emailVerified: value.email_verified } : {}) }; } catch { return null; }
}
