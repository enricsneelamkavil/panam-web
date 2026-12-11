"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { useRouter, useSearchParams } from "next/navigation";

import {
  cloudAccessLock,
  cloudAction,
  cloudSignOutEvent,
  cloudSignOutPending,
  completeCloudSignIn,
  lockForCloudSignIn,
  readCloudAuthorization,
  readCloudSession,
  rememberCloudSession,
  retryCloudSignOut,
  withCloudAuthRequest,
} from "@/lib/cloud-session";
import { ThemeToggle } from "@/components/layout/theme-toggle";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader } from "@/components/ui/card";

type EntryState =
  "checking" | "ready" | "offline" | "error" | "revocation-pending" | "authenticating" | "opening";
const googleAttemptKey = "panam.cloud.google-attempt";

export function CloudLogin() {
  const router = useRouter();
  const outcome = useSearchParams().get("auth");
  const notice =
    outcome === "linked"
      ? "Google is linked. Sign in with Google to continue."
      : outcome === "failed"
        ? "Google sign-in could not be completed."
        : "";
  const [entry, setEntry] = useState<EntryState>("checking");
  const [attempt, setAttempt] = useState(0);
  const [message, setMessage] = useState("");
  const [recovery, setRecovery] = useState(false);
  const [replacement, setReplacement] = useState<{ code: string; lock: string } | null>(null);
  const auth = useRef<AbortController | null>(null);
  const resumedSignOut = useRef<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function authorizeEntry() {
      const lock = cloudAccessLock();
      // Only the tab that initiated Google sign-in may finish this attempt.
      if (lock && sessionStorage.getItem(googleAttemptKey) === lock) {
        const session = outcome !== "failed" && (await readCloudSession(signal));
        signal.throwIfAborted();
        sessionStorage.removeItem(googleAttemptKey);
        if (session && completeCloudSignIn(lock)) return { status: "online", session } as const;
      }
      return readCloudAuthorization(signal);
    }
    void authorizeEntry()
      .then(({ status, session }) => {
        if (signal.aborted) return;
        if (session) {
          setEntry("opening");
          router.replace("/today/");
        } else if (status === "signed-out") {
          rememberCloudSession(null);
          const lock = cloudAccessLock();
          setEntry(
            cloudSignOutPending() ? "revocation-pending" : navigator.onLine ? "ready" : "offline",
          );
          // A document navigation can interrupt confirmation from the old page.
          if (lock?.startsWith("pending:online:") && resumedSignOut.current !== lock) {
            resumedSignOut.current = lock;
            void retryCloudSignOut();
          }
        } else {
          setEntry("offline");
        }
      })
      .catch(() => {
        if (!signal.aborted) setEntry("error");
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
      setReplacement(null);
      retry();
    }
    function onStorage(event: StorageEvent) {
      if (event.key === cloudSignOutEvent) onSignOut();
    }
    function onPageHide() {
      auth.current?.abort();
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

  function openWorkspace(lock: string) {
    if (!completeCloudSignIn(lock)) return;
    setEntry("opening");
    router.replace("/today/");
  }

  async function signIn(google: boolean, code?: string) {
    if (entry !== "ready") return;
    if (!navigator.onLine) {
      setEntry("offline");
      return;
    }
    const lock = lockForCloudSignIn();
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
      let guestCreated = false;
      try {
        // A rejected session can still have a browser cookie. Clear it only
        // after the user chooses which authentication flow to start.
        await cloudAction("/api/auth/sign-out");
        if (!current()) return;
        if (google) {
          const response = await cloudAction("/api/auth/sign-in/social");
          if (!current()) return;
          if (!response.url) throw new Error("Google could not start.");
          sessionStorage.setItem(googleAttemptKey, lock);
          window.location.assign(response.url);
          return;
        }
        await cloudAction("/api/auth/sign-in/anonymous");
        if (!current()) return;
        guestCreated = true;
        // Verifying the temporary guest before redemption would assign it an owner.
        const result = code ? await cloudAction("/api/guest/recover", { code }) : null;
        if (!current()) return;
        if (code && !result?.code) throw new Error("Recovery could not be completed.");
        const session = await readCloudSession(controller.signal);
        if (!current()) return;
        if (!session?.guest)
          throw new Error("Panam could not verify the guest session. Try again.");
        if (result?.code) {
          setReplacement({ code: result.code, lock });
          setEntry("ready");
        } else {
          openWorkspace(lock);
        }
      } catch (error) {
        if (!current()) return;
        if (code && guestCreated) await cloudAction("/api/auth/sign-out").catch(() => {});
        if (!current()) return;
        setMessage(error instanceof Error ? error.message : "Sign-in failed.");
        setEntry("ready");
      }
    });
  }

  function recover(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const code = String(new FormData(event.currentTarget).get("code") ?? "").trim();
    void signIn(false, code);
  }

  if (entry === "checking" || entry === "opening") {
    return (
      <main className="grid min-h-dvh place-items-center px-6 py-12">
        <p role="status">{entry === "checking" ? "Checking your session…" : "Opening Panam…"}</p>
      </main>
    );
  }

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
          ) : replacement ? (
            <>
              <p>Save your new recovery code before continuing.</p>
              <code className="block break-all">{replacement.code}</code>
              <Button onClick={() => openWorkspace(replacement.lock)}>Continue to Panam</Button>
            </>
          ) : (
            <>
              <Button className="w-full" disabled={busy} onClick={() => void signIn(true)}>
                Sign in with Google
              </Button>
              <Button
                className="w-full"
                variant="outline"
                disabled={busy}
                onClick={() => void signIn(false)}
              >
                Continue as guest
              </Button>
              <p className="text-sm text-muted-foreground">
                Continuing as guest creates a new account. Use your recovery code to open an
                existing guest workspace.
              </p>
              <Button variant="ghost" disabled={busy} onClick={() => setRecovery(!recovery)}>
                Recover a guest account
              </Button>
              {recovery && (
                <form className="space-y-2" onSubmit={recover}>
                  <label htmlFor="recovery-code" className="block text-sm">
                    Recovery code
                  </label>
                  <input
                    id="recovery-code"
                    name="code"
                    required
                    autoComplete="off"
                    className="w-full rounded border bg-background px-3 py-2"
                  />
                  <Button type="submit" disabled={busy}>
                    Recover account
                  </Button>
                </form>
              )}
            </>
          )}
        </CardContent>
      </Card>
    </main>
  );
}
