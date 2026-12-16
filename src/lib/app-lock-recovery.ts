import { hostedFetch } from "@/lib/hosted-integrations";
import { z } from "zod";

import { sha256 } from "@/data/cloud/migration";

import { cloudAccessLock, CloudActionError } from "./cloud-session";

const attemptKey = "panam.cloud.app-lock-recovery";
const hex = z.string().regex(/^[a-f0-9]{64}$/);
const attemptSchema = z.object({
  ownerId: z.uuid(),
  databaseName: z.string(),
  snapshot: hex,
  nonce: hex,
});

export type AppLockRecoveryAttempt = z.infer<typeof attemptSchema>;

export function readAppLockRecovery() {
  try {
    return attemptSchema.parse(JSON.parse(sessionStorage.getItem(attemptKey) ?? "null"));
  } catch {
    return null;
  }
}

export function clearAppLockRecovery() {
  try {
    sessionStorage.removeItem(attemptKey);
  } catch {
    // Restricted storage cannot resume the recovery flow after the redirect.
  }
}

export function saveAppLockRecovery(attempt: AppLockRecoveryAttempt) {
  sessionStorage.setItem(attemptKey, JSON.stringify(attempt));
}

export function checkAppLockRecoveryOnline() {
  if (cloudAccessLock() || !navigator.onLine)
    throw new Error("Connect and verify your cloud session to recover the app lock.");
}

export async function appLockRecoveryRequest(
  action: "start" | "consume",
  attempt: AppLockRecoveryAttempt,
  signal: AbortSignal,
) {
  checkAppLockRecoveryOnline();
  const binding = await sha256(
    new TextEncoder().encode(
      JSON.stringify([attempt.nonce, attempt.ownerId, attempt.databaseName, attempt.snapshot]),
    ),
  );
  const response = await hostedFetch(`/api/app-lock/recovery/${action}`, {
    method: "POST",
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    headers: {
      "x-panam-workspace-owner": attempt.ownerId,
      "x-panam-recovery-binding": binding,
    },
    signal,
  });
  if (!response.ok) {
    const result = z
      .object({ error: z.string() })
      .safeParse(await response.json().catch(() => null));
    throw new CloudActionError(
      response.status,
      result.success ? result.data.error : "Google verification failed. Start recovery again.",
    );
  }
  if (action === "consume") {
    if (response.status !== 204) throw new Error("Google verification could not be confirmed.");
    return null;
  }
  const url = new URL(z.object({ url: z.url() }).parse(await response.json()).url);
  if (url.origin !== "https://accounts.google.com")
    throw new Error("Google verification could not be started.");
  return url.href;
}
