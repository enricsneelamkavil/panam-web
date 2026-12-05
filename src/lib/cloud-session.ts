import { z } from "zod";

export const cloudAuthEnabled = process.env.NEXT_PUBLIC_PANAM_CLOUD_AUTH === "true";

const sessionSchema = z.object({
  ownerId: z.uuid(), guest: z.boolean(), expiresAt: z.number().optional(),
});
const offlineKey = "panam.cloud.offline-owner";
export const cloudSignOutEvent = "panam.cloud.signed-out";

export function offlineCloudSession() {
  try {
    const session = sessionSchema.parse(JSON.parse(sessionStorage.getItem(offlineKey) ?? "null"));
    return session.expiresAt && session.expiresAt > Date.now() ? session : null;
  } catch {
    return null;
  }
}

export function rememberCloudSession(session: CloudSession | null) {
  try {
    if (session?.expiresAt) sessionStorage.setItem(offlineKey, JSON.stringify(session));
    else sessionStorage.removeItem(offlineKey);
  } catch {
    // Storage restrictions can prevent offline reopening.
  }
}

export type CloudSession = z.infer<typeof sessionSchema>;

export async function readCloudSession(): Promise<CloudSession | null> {
  const response = await fetch("/api/session", { cache: "no-store", credentials: "same-origin" });
  if (response.status === 401) return null;
  if (!response.ok) throw new Error("Panam could not check your session. Try again.");
  return sessionSchema.parse(await response.json());
}

export async function cloudAction(path: string, body?: object) {
  const response = await fetch(path, {
    method: "POST",
    credentials: "same-origin",
    ...(body
      ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
      : {}),
  });
  if (response.ok && path === "/api/auth/sign-out") {
    rememberCloudSession(null);
    try { localStorage.setItem(cloudSignOutEvent, crypto.randomUUID()); } catch { /* other tabs revalidate */ }
  }
  if (response.status === 204) return {};
  const data = z
    .object({
      url: z.url().optional(),
      code: z.string().optional(),
      connected: z.boolean().optional(),
      error: z.string().optional(),
    })
    .parse(await response.json().catch(() => ({})));
  if (!response.ok) throw new Error(data.error ?? "Panam could not complete this request.");
  return data;
}
