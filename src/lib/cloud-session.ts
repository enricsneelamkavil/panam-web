import { z } from "zod";

export const cloudAuthEnabled = process.env.NEXT_PUBLIC_PANAM_CLOUD_AUTH === "true";

const sessionSchema = z.object({
  ownerId: z.uuid(),
  guest: z.boolean(),
  expiresAt: z.number().optional(),
});
const offlineKey = "panam.cloud.offline-owner";
export const cloudSignOutEvent = "panam.cloud.signed-out";
export const cloudSessionInvalidEvent = "panam-cloud-session-invalid";

// This marker authorizes no server requests. It ties an offline-only workspace
// selection to the browser's cookie data and expires with the verified session.
const offlineCookie = "panam_offline_owner";

export function offlineCloudSession() {
  try {
    const session = sessionSchema.parse(JSON.parse(localStorage.getItem(offlineKey) ?? "null"));
    const bound = document.cookie
      .split(";")
      .some((entry) => entry.trim() === `${offlineCookie}=${session.ownerId}`);
    return bound && session.expiresAt && session.expiresAt > Date.now() ? session : null;
  } catch {
    return null;
  }
}

export function rememberCloudSession(session: CloudSession | null) {
  const secure = location.protocol === "https:" ? "; Secure" : "";
  const attributes = `Path=/; SameSite=Strict${secure}`;
  try {
    if (session?.expiresAt && session.expiresAt > Date.now()) {
      document.cookie = `${offlineCookie}=${session.ownerId}; Expires=${new Date(session.expiresAt).toUTCString()}; ${attributes}`;
      localStorage.setItem(offlineKey, JSON.stringify(session));
    } else {
      document.cookie = `${offlineCookie}=; Max-Age=0; ${attributes}`;
      localStorage.removeItem(offlineKey);
    }
  } catch {
    // Restricted browser storage prevents offline reopening.
  }
}

export type CloudSession = z.infer<typeof sessionSchema>;

export async function readCloudSession(signal?: AbortSignal): Promise<CloudSession | null> {
  const response = await fetch("/api/session", {
    cache: "no-store",
    credentials: "same-origin",
    ...(signal ? { signal } : {}),
  });
  if (response.status === 401) return null;
  if (!response.ok) throw new Error("Panam could not check your session. Try again.");
  const session = sessionSchema.parse(await response.json());
  return session.expiresAt !== undefined && session.expiresAt <= Date.now() ? null : session;
}

type CloudAuthorization =
  | { status: "online" | "offline"; session: CloudSession }
  | { status: "signed-out" | "unavailable"; session: null };

export async function readCloudAuthorization(signal: AbortSignal): Promise<CloudAuthorization> {
  if (navigator.onLine) {
    try {
      const session = await readCloudSession(signal);
      signal.throwIfAborted();
      return session ? { status: "online", session } : { status: "signed-out", session };
    } catch (error) {
      signal.throwIfAborted();
      if (!(error instanceof TypeError)) throw error;
    }
  }

  const session = offlineCloudSession();
  return session ? { status: "offline", session } : { status: "unavailable", session };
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
    window.dispatchEvent(new Event(cloudSessionInvalidEvent));
    try {
      localStorage.setItem(cloudSignOutEvent, crypto.randomUUID());
    } catch {
      /* other tabs revalidate */
    }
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
