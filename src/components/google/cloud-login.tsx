"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { flushSync } from "react-dom";
import { useRouter, useSearchParams } from "next/navigation";

import {
  cloudAccessLock,
  cloudAction,
  CloudActionError,
  cloudSignOutEvent,
  cloudSignOutPending,
  completeCloudSignIn,
  googleLinkOwner,
  lockForCloudSignIn,
  readBoundCloudSession,
  readCloudAuthorization,
  readCloudSession,
  rememberCloudSession,
  retryCloudSignOut,
  signOutCloudSession,
  withCloudAuthRequest,
} from "@/lib/cloud-session";
import { ThemeToggle } from "@/components/layout/theme-toggle";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader } from "@/components/ui/card";

import { RecoveryCode } from "./recovery-code";

type EntryState =
  "checking" | "ready" | "offline" | "error" | "revocation-pending" | "authenticating" | "opening";
type Recovered = { lock: string; ownerId: string; code?: string };
const googleAttemptKey = "panam.cloud.google-attempt";
const recoveryAttemptKey = "panam.cloud.recovery-attempt";
const missingRecoveryResponse =
  "Panam could not confirm recovery. Stay on this device and check recovery status before trying again.";

export function CloudLogin() {
  const router = useRouter();
  const outcome = useSearchParams().get("auth");
  const [entry, setEntry] = useState<EntryState>("checking");
  const [attempt, setAttempt] = useState(0);
  const [message, setMessage] = useState("");
  const [recovery, setRecovery] = useState(false);
  const [pendingRecovery, setPendingRecovery] = useState(false);
  const [recovered, setRecovered] = useState<Recovered | null>(null);
  const [link, setLink] = useState<{ canReturn: boolean } | null>(null);
  const auth = useRef<AbortController | null>(null);
  const resumedSignOut = useRef<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function authorizeEntry() {
      const lock = cloudAccessLock();
      const expected = googleLinkOwner(lock);
      const googleAttempt = lock && sessionStorage.getItem(googleAttemptKey) === lock;
      if (expected && lock) {
        setLink({ canReturn: false });
        if (navigator.onLine) {
          const session = await readBoundCloudSession(signal);
          signal.throwIfAborted();
          if (cloudAccessLock() !== lock) return;
          const sameOwner = session && session !== "unbound" && session.ownerId === expected;
          if (googleAttempt && sameOwner && !session.guest && completeCloudSignIn(lock)) {
            sessionStorage.removeItem(googleAttemptKey);
            setEntry("opening");
            router.replace("/today/");
            return;
          }
          if (googleAttempt && session && !sameOwner) {
            setMessage(
              "That Google account could not confirm the link. Choose the Google account you linked.",
            );
          }
          setLink({ canReturn: Boolean(sameOwner && session.guest) });
        }
        setEntry(navigator.onLine ? "ready" : "offline");
        return;
      }
      setLink(null);
      if (googleAttempt) {
        const session = outcome !== "failed" && (await readCloudSession(signal));
        signal.throwIfAborted();
        sessionStorage.removeItem(googleAttemptKey);
        if (session && !session.guest && completeCloudSignIn(lock)) {
          setEntry("opening");
          router.replace("/today/");
          return;
        }
      }
      if (lock && sessionStorage.getItem(recoveryAttemptKey) === lock) {
        const session = await readBoundCloudSession(signal);
        signal.throwIfAborted();
        if (cloudAccessLock() !== lock) return;
        if (session && session !== "unbound" && session.guest) {
          setRecovered({ lock, ownerId: session.ownerId });
        } else {
          setRecovery(true);
          setPendingRecovery(session === "unbound");
          if (session === "unbound") setMessage(missingRecoveryResponse);
          else {
            sessionStorage.removeItem(recoveryAttemptKey);
            setMessage(
              "Panam could not restore the recovery session. Try your saved code. If it was already used and you lost the new session, you’ll need a financial backup.",
            );
          }
        }
        setEntry("ready");
        return;
      }
      const { status, session } = await readCloudAuthorization(signal);
      if (signal.aborted) return;
      if (session) {
        setEntry("opening");
        router.replace("/today/");
      } else if (status === "signed-out") {
        rememberCloudSession(null);
        setEntry(
          cloudSignOutPending() ? "revocation-pending" : navigator.onLine ? "ready" : "offline",
        );
        if (lock?.startsWith("pending:online:") && resumedSignOut.current !== lock) {
          resumedSignOut.current = lock;
          void retryCloudSignOut();
        }
      } else {
        setEntry("offline");
      }
    }
    void authorizeEntry().catch(() => {
      if (!signal.aborted) setEntry(navigator.onLine ? "error" : "offline");
    });
    return () => controller.abort();
  }, [attempt, outcome, router]);

  function retry() {
    setMessage("");
    setEntry("checking");
    setAttempt((value) => value + 1);
  }

  useEffect(() => {
    function onSignOut() {
      auth.current?.abort();
      setRecovered(null);
      setPendingRecovery(false);
      retry();
    }
    function onStorage(event: StorageEvent) {
      if (event.key === cloudSignOutEvent) onSignOut();
    }
    function onPageHide() {
      auth.current?.abort();
      flushSync(() => setRecovered(null));
    }
    function onPageShow(event: PageTransitionEvent) {
      if (event.persisted) onSignOut();
    }
    window.addEventListener(cloudSignOutEvent, onSignOut);
    window.addEventListener("storage", onStorage);
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      auth.current?.abort();
      window.removeEventListener(cloudSignOutEvent, onSignOut);
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("pageshow", onPageShow);
    };
  }, []);

  useEffect(() => {
    if (entry !== "offline") return;
    window.addEventListener("online", retry);
    return () => window.removeEventListener("online", retry);
  }, [entry]);

  function openWorkspace(lock: string, path = "/today/") {
    if (!completeCloudSignIn(lock)) return;
    sessionStorage.removeItem(recoveryAttemptKey);
    sessionStorage.removeItem(googleAttemptKey);
    setRecovered(null);
    setEntry("opening");
    router.replace(path);
  }

  async function openVerifiedGuest(ownerId: string, lock: string, path?: string) {
    setEntry("checking");
    try {
      const signal = AbortSignal.timeout(15_000);
      if (path === "/profile/")
        await cloudAction("/api/google/link/cancel", undefined, { ownerId, signal });
      const session = await readBoundCloudSession(signal);
      if (cloudAccessLock() !== lock) return;
      if (session && session !== "unbound" && session.guest && session.ownerId === ownerId) {
        openWorkspace(lock, path);
        return;
      }
      setRecovered(null);
      retry();
    } catch (error) {
      if (cloudAccessLock() === lock) {
        if (error instanceof CloudActionError && [401, 409].includes(error.status)) {
          retry();
          return;
        }
        setMessage("Panam could not verify your session. Connect to the internet and try again.");
        setEntry("ready");
      }
    }
  }

  async function signIn(method: "google" | "guest" | "recover", code?: string) {
    if (entry !== "ready") return;
    if (!navigator.onLine) {
      setEntry("offline");
      return;
    }
    const previous = cloudAccessLock();
    const continuing =
      method === "recover" && previous && sessionStorage.getItem(recoveryAttemptKey) === previous;
    const lock = continuing
      ? previous
      : lockForCloudSignIn({ linkOwner: googleLinkOwner(previous) });
    if (!lock) {
      setEntry("revocation-pending");
      return;
    }
    const controller = new AbortController();
    auth.current?.abort();
    auth.current = controller;
    const current = () => !controller.signal.aborted && cloudAccessLock() === lock;
    setEntry("authenticating");
    setMessage("");
    await withCloudAuthRequest(async () => {
      if (!current()) return;
      let submitted = false;
      try {
        if (!continuing) {
          // CL8 requires a confirmed sign-out before replacing a stale cookie.
          await cloudAction("/api/auth/sign-out");
          if (!current()) return;
          if (method === "google") {
            const response = await cloudAction("/api/auth/sign-in/social");
            if (!current()) return;
            if (!response.url) throw new Error("Google could not start.");
            sessionStorage.setItem(googleAttemptKey, lock);
            window.location.assign(response.url);
            return;
          }
          await cloudAction("/api/auth/sign-in/anonymous");
          if (!current()) return;
        }

        if (method === "recover") {
          sessionStorage.setItem(recoveryAttemptKey, lock);
          submitted = true;
          const signal = AbortSignal.timeout(15_000);
          const result = await cloudAction("/api/guest/recover", { code }, { signal });
          if (!current()) return;
          const session = await readBoundCloudSession(signal);
          if (!current()) return;
          if (!session || session === "unbound" || !session.guest)
            throw new Error("Could not verify recovery.");
          setRecovered({
            ...(result.code ? { code: result.code } : {}),
            lock,
            ownerId: session.ownerId,
          });
          setPendingRecovery(false);
          setEntry("ready");
          return;
        }

        const session = await readCloudSession(controller.signal);
        if (!current()) return;
        if (!session?.guest)
          throw new Error("Panam could not verify the guest session. Try again.");
        openWorkspace(lock);
      } catch (error) {
        if (!current()) return;
        if (submitted) {
          if (
            !continuing &&
            error instanceof CloudActionError &&
            [400, 429].includes(error.status)
          ) {
            sessionStorage.removeItem(recoveryAttemptKey);
            await cloudAction("/api/auth/sign-out").catch(() => {});
            if (!current()) return;
            setMessage(
              error.status === 429
                ? error.message
                : "This recovery code is invalid, was replaced, or has already been used.",
            );
          } else {
            // A failed response does not prove the ownership transaction failed.
            // Keep the cookie and check its binding without provisioning a workspace.
            retry();
            return;
          }
        } else {
          setMessage(error instanceof Error ? error.message : "Sign-in failed.");
        }
        setEntry("ready");
      }
    });
  }

  function recover(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const code = String(new FormData(form).get("code") ?? "").trim();
    form.reset();
    void signIn("recover", code);
  }

  function resumeGuest() {
    const lock = cloudAccessLock();
    const ownerId = googleLinkOwner(lock);
    if (lock && ownerId) void openVerifiedGuest(ownerId, lock, "/profile/");
  }

  function leaveLink() {
    sessionStorage.removeItem(googleAttemptKey);
    void signOutCloudSession();
    router.replace("/login/");
  }

  if (entry === "checking" || entry === "opening") {
    return (
      <main className="grid min-h-dvh place-items-center px-6 py-12">
        <p role="status">{entry === "checking" ? "Checking your session…" : "Opening Panam…"}</p>
      </main>
    );
  }

  const notice =
    outcome === "conflict" && link
      ? "This Google account conflicts with an existing Panam account. Both workspaces are unchanged. Return to your guest account to try another Google account."
      : outcome === "canceled" && link
        ? "Google linking was canceled. You can return to your guest account."
        : outcome === "expired"
          ? "Your session expired before Google authorization could finish. Sign in again to continue."
          : outcome === "failed"
            ? link && link.canReturn
              ? "Google linking could not be completed. You can return to your guest account."
              : "Google sign-in could not be completed."
            : "";
  const busy = entry === "authenticating";
  return (
    <main className="grid min-h-dvh place-items-center px-6 py-12">
      <div className="absolute top-5 right-5">
        <ThemeToggle />
      </div>
      <Card className="w-full">
        <CardHeader>
          <h1 className="text-3xl font-semibold tracking-tight">Welcome to Panam</h1>
          <CardDescription>Sign in with Google or use a guest account.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {message ? (
            <p role="alert" className="text-sm text-destructive">
              {message}
            </p>
          ) : notice ? (
            <p role="status" className="text-sm">
              {notice}
            </p>
          ) : null}
          {entry === "revocation-pending" ? (
            <>
              <p role="status" className="text-sm">
                You’re signed out on this device. Server sign-out is unconfirmed. Connect to the
                internet and retry to finish signing out.
              </p>
              <Button className="w-full" onClick={() => void retryCloudSignOut()}>
                Finish signing out
              </Button>
            </>
          ) : entry === "offline" || entry === "error" ? (
            <>
              <p role="alert" className="text-sm">
                {entry === "offline"
                  ? "Connect to the internet to sign in."
                  : "The sign-in service is unavailable. Try again."}
              </p>
              <Button className="w-full" onClick={retry}>
                Try again
              </Button>
            </>
          ) : recovered ? (
            <>
              <p>Your guest account was recovered.</p>
              {recovered.code ? (
                <RecoveryCode
                  code={recovered.code}
                  onDone={() => void openVerifiedGuest(recovered.ownerId, recovered.lock)}
                  doneLabel="Continue to Panam"
                />
              ) : (
                <>
                  <p className="text-sm">
                    The new code was unavailable. Continue to your workspace and issue another code
                    from your profile before signing out.
                  </p>
                  <Button onClick={() => void openVerifiedGuest(recovered.ownerId, recovered.lock)}>
                    Continue to Panam
                  </Button>
                </>
              )}
            </>
          ) : link ? (
            link.canReturn ? (
              <Button onClick={resumeGuest}>Return to guest account</Button>
            ) : (
              <>
                <p className="text-sm">
                  Sign in with the Google account you chose to confirm the link and reopen your
                  workspace. If the link did not finish, return to regular sign-in to recover your
                  guest account.
                </p>
                <Button className="w-full" disabled={busy} onClick={() => void signIn("google")}>
                  Sign in with Google
                </Button>
                <Button variant="outline" disabled={busy} onClick={leaveLink}>
                  Return to regular sign-in
                </Button>
              </>
            )
          ) : (
            <>
              {!pendingRecovery && (
                <>
                  <Button className="w-full" disabled={busy} onClick={() => void signIn("google")}>
                    Sign in with Google
                  </Button>
                  <Button
                    className="w-full"
                    variant="outline"
                    disabled={busy}
                    onClick={() => void signIn("guest")}
                  >
                    Continue as guest
                  </Button>
                  <p className="text-sm text-muted-foreground">
                    Continuing as guest creates a new account. Save a recovery code from your
                    profile to sign in again after your guest session ends or on another device.
                  </p>
                  <Button
                    variant="ghost"
                    disabled={busy}
                    aria-expanded={recovery}
                    onClick={() => setRecovery(!recovery)}
                  >
                    Recover a guest account
                  </Button>
                </>
              )}
              {recovery && (
                <form className="space-y-2" onSubmit={recover}>
                  <label htmlFor="recovery-code" className="block text-sm">
                    Recovery code
                  </label>
                  <input
                    id="recovery-code"
                    name="code"
                    type="password"
                    required
                    autoComplete="off"
                    maxLength={128}
                    className="w-full rounded border bg-background px-3 py-2"
                  />
                  <Button type="submit" disabled={busy}>
                    Recover account
                  </Button>
                  {pendingRecovery && (
                    <Button type="button" variant="outline" disabled={busy} onClick={retry}>
                      Check recovery status
                    </Button>
                  )}
                </form>
              )}
            </>
          )}
        </CardContent>
      </Card>
    </main>
  );
}
