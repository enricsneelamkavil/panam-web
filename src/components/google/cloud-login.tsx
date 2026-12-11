"use client";

import { useEffect, useState, type FormEvent } from "react";
import { useRouter, useSearchParams } from "next/navigation";

import { cloudAction, readCloudAuthorization, rememberCloudSession } from "@/lib/cloud-session";
import { ThemeToggle } from "@/components/layout/theme-toggle";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader } from "@/components/ui/card";

type EntryState = "checking" | "ready" | "offline" | "error" | "authenticating" | "opening";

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
  const [replacement, setReplacement] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void readCloudAuthorization(signal)
      .then(({ status, session }) => {
        if (signal.aborted) return;
        if (session) {
          setEntry("opening");
          router.replace("/today/");
        } else if (status === "signed-out") {
          rememberCloudSession(null);
          setEntry("ready");
        } else {
          setEntry("offline");
        }
      })
      .catch(() => {
        if (!signal.aborted) setEntry("error");
      });
    return () => controller.abort();
  }, [attempt, router]);

  function retry() {
    setMessage("");
    setEntry("checking");
    setAttempt((value) => value + 1);
  }

  useEffect(() => {
    if (entry !== "offline") return;
    window.addEventListener("online", retry);
    return () => window.removeEventListener("online", retry);
  }, [entry]);

  function openWorkspace() {
    setEntry("opening");
    router.replace("/today/");
  }

  async function signIn(google: boolean, code?: string) {
    if (entry !== "ready") return;
    if (!navigator.onLine) {
      setEntry("offline");
      return;
    }
    setEntry("authenticating");
    setMessage("");
    let guestCreated = false;
    try {
      if (google) {
        const response = await cloudAction("/api/auth/sign-in/social");
        if (!response.url) throw new Error("Google could not start.");
        window.location.assign(response.url);
        return;
      }
      await cloudAction("/api/auth/sign-in/anonymous");
      guestCreated = true;
      if (code) {
        const result = await cloudAction("/api/guest/recover", { code });
        if (!result.code) throw new Error("Recovery could not be completed.");
        setReplacement(result.code);
        setEntry("ready");
        return;
      }
      openWorkspace();
    } catch (error) {
      if (code && guestCreated) await cloudAction("/api/auth/sign-out").catch(() => {});
      setMessage(error instanceof Error ? error.message : "Sign-in failed.");
      setEntry("ready");
    }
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
          {entry === "offline" || entry === "error" ? (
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
              <code className="block break-all">{replacement}</code>
              <Button onClick={openWorkspace}>Continue to Panam</Button>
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
