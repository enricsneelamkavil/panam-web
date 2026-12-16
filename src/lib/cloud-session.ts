import { z } from "zod";
import { hostedFetch, hostedIntegrationsDisabled } from "./hosted-integrations";

export const cloudAuthEnabled =
  !hostedIntegrationsDisabled && process.env.NEXT_PUBLIC_PANAM_CLOUD_AUTH === "true";

const sessionSchema = z.object({
  ownerId: z.uuid(),
  guest: z.boolean(),
  appLockRecoveryEligible: z.boolean().optional(),
  expiresAt: z.number().optional(),
});
const offlineKey = "panam.cloud.offline-owner";
export const cloudSignOutEvent = "panam.cloud.signed-out";
export const cloudSessionInvalidEvent = "panam-cloud-session-invalid";

// This marker authorizes no server requests. It ties an offline-only workspace
// selection to the browser's cookie data and expires with the verified session.
const offlineCookie = "panam_offline_owner";
const lockCookie = "panam_cloud_access_lock";
const signOutPath = "/api/auth/sign-out";
let fallbackLock: string | null = null;
let revocation: Promise<void> | undefined;

function writeCookie(name: string, value: string, lifetime: string) {
  const secure = location.protocol === "https:" ? "; Secure" : "";
  document.cookie = `${name}=${value}; ${lifetime}; Path=/; SameSite=Strict${secure}`;
}

export function cloudAccessLock(): string | null {
  try {
    const lock = localStorage.getItem(cloudSignOutEvent);
    // Before CL8 this key held a one-off event ID, even after signing in again.
    if (lock?.startsWith("pending:") || lock?.startsWith("locked:")) return lock;
  } catch {
    // Cookies can still preserve the lock when local storage is restricted.
  }
  return (
    document.cookie
      .split("; ")
      .find((entry) => entry.startsWith(`${lockCookie}=`))
      ?.slice(lockCookie.length + 1) ?? fallbackLock
  );
}

function setAccessLock(lock: string | null) {
  try {
    if (lock) localStorage.setItem(cloudSignOutEvent, lock);
    else localStorage.removeItem(cloudSignOutEvent);
    fallbackLock = null;
    writeCookie(lockCookie, "", "Max-Age=0");
  } catch {
    fallbackLock = lock;
    writeCookie(lockCookie, lock ?? "", lock ? "Max-Age=604800" : "Max-Age=0");
  }
}

export function cloudSignOutPending() {
  return cloudAccessLock()?.startsWith("pending:") ?? false;
}

export function googleLinkOwner(lock: string | null) {
  return lock?.match(/^locked:google-link:([a-f0-9-]{36}):[a-f0-9-]{36}$/)?.[1] ?? null;
}

export function lockForCloudSignIn({
  linkOwner,
  navigating = false,
}: { linkOwner?: string | null; navigating?: boolean } = {}) {
  if (cloudSignOutPending()) return null;
  const lock = `locked:${linkOwner ? `google-link:${linkOwner}:` : ""}${crypto.randomUUID()}`;
  setAccessLock(lock);
  rememberCloudSession(null);
  // A document redirect owns this tab's navigation. The storage event still locks other tabs.
  if (!navigating) window.dispatchEvent(new Event(cloudSessionInvalidEvent));
  return lock;
}

export function completeCloudSignIn(lock: string) {
  if (cloudAccessLock() !== lock) return false;
  setAccessLock(null);
  return true;
}

export async function withCloudAuthRequest<T>(run: () => Promise<T>): Promise<T> {
  return navigator.locks ? navigator.locks.request("panam-cloud-auth", run) : run();
}

export function retryCloudSignOut() {
  const lock = cloudAccessLock();
  if (!lock?.startsWith("pending:") || !navigator.onLine || revocation) return revocation;
  revocation = withCloudAuthRequest(async () => {
    if (cloudAccessLock() === lock) {
      await cloudAction(signOutPath);
      if (cloudAccessLock() === lock) setAccessLock(lock.replace("pending:", "locked:"));
    }
  })
    .catch(() => {
      // Keep the device locked and the server-session status unconfirmed.
    })
    .finally(() => {
      revocation = undefined;
      window.dispatchEvent(new Event(cloudSignOutEvent));
    });
  return revocation;
}

export function signOutCloudSession() {
  if (!cloudSignOutPending()) {
    const connection = navigator.onLine ? "online" : "offline";
    setAccessLock(`pending:${connection}:${crypto.randomUUID()}`);
  }
  rememberCloudSession(null);
  window.dispatchEvent(new Event(cloudSessionInvalidEvent));
  window.dispatchEvent(new Event(cloudSignOutEvent));
  return retryCloudSignOut();
}

export function offlineCloudSession() {
  if (cloudAccessLock()) return null;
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
  try {
    if (session?.expiresAt && session.expiresAt > Date.now() && !cloudAccessLock()) {
      writeCookie(
        offlineCookie,
        session.ownerId,
        `Expires=${new Date(session.expiresAt).toUTCString()}`,
      );
      localStorage.setItem(offlineKey, JSON.stringify(session));
    } else {
      writeCookie(offlineCookie, "", "Max-Age=0");
      localStorage.removeItem(offlineKey);
    }
  } catch {
    // Restricted browser storage prevents offline reopening.
  }
}

export type CloudSession = z.infer<typeof sessionSchema>;

async function fetchCloudSession(path: string, signal?: AbortSignal) {
  const response = await hostedFetch(path, {
    cache: "no-store",
    credentials: "same-origin",
    ...(signal ? { signal } : {}),
  });
  if (response.status === 401) return null;
  if (response.status === 204) return "unbound" as const;
  if (!response.ok) throw new Error("Panam could not check your session. Try again.");
  const session = sessionSchema.parse(await response.json());
  return session.expiresAt !== undefined && session.expiresAt <= Date.now() ? null : session;
}

export async function readCloudSession(signal?: AbortSignal) {
  const session = await fetchCloudSession("/api/session", signal);
  return session === "unbound" ? null : session;
}

export function readBoundCloudSession(signal?: AbortSignal) {
  return fetchCloudSession("/api/session?existing=1", signal);
}

type CloudAuthorization =
  | { status: "online" | "offline"; session: CloudSession }
  | { status: "signed-out" | "unavailable"; session: null };

export async function readCloudAuthorization(signal: AbortSignal): Promise<CloudAuthorization> {
  if (cloudAccessLock()) return { status: "signed-out", session: null };
  if (navigator.onLine) {
    try {
      const session = await readCloudSession(signal);
      signal.throwIfAborted();
      if (cloudAccessLock()) return { status: "signed-out", session: null };
      return session ? { status: "online", session } : { status: "signed-out", session };
    } catch (error) {
      signal.throwIfAborted();
      if (!(error instanceof TypeError)) throw error;
    }
  }

  const session = offlineCloudSession();
  return session ? { status: "offline", session } : { status: "unavailable", session };
}

export async function verifyCloudDeviceSession(
  expected: CloudSession,
  allowOffline: boolean,
  signal: AbortSignal,
) {
  const { status, session } = await readCloudAuthorization(signal);
  signal.throwIfAborted();
  if (
    cloudAccessLock() ||
    !session ||
    session.ownerId !== expected.ownerId ||
    session.guest !== expected.guest ||
    session.expiresAt === undefined ||
    session.expiresAt !== expected.expiresAt ||
    session.expiresAt <= Date.now() ||
    (status === "offline" && !allowOffline)
  )
    throw new Error("Verify your cloud session before using device authentication.");
}

export class CloudActionError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function cloudAction(
  path: string,
  body?: object,
  options?: { ownerId?: string; signal?: AbortSignal },
) {
  const response = await hostedFetch(path, {
    method: "POST",
    cache: "no-store",
    credentials: "same-origin",
    signal: path === signOutPath ? AbortSignal.timeout(10_000) : (options?.signal ?? null),
    ...(path === signOutPath ? { keepalive: true } : {}),
    headers: {
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(options?.ownerId ? { "x-panam-workspace-owner": options.ownerId } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (response.status === 204) return {};
  if (path === signOutPath) throw new Error("Server sign-out could not be confirmed. Try again.");
  const data = z
    .object({
      url: z.url().optional(),
      code: z
        .string()
        .regex(/^[A-Za-z0-9_-]{43}$/)
        .optional(),
      connected: z.boolean().optional(),
      error: z.string().optional(),
    })
    .parse(await response.json().catch(() => ({})));
  if (!response.ok)
    throw new CloudActionError(
      response.status,
      data.error ?? "Panam could not complete this request.",
    );
  return data;
}
