"use client";

import { useEffect, useState, type FormEvent } from "react";
import { useRouter, useSearchParams } from "next/navigation";

import { cloudAction, readCloudSession } from "@/lib/cloud-session";
import { ThemeToggle } from "@/components/layout/theme-toggle";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader } from "@/components/ui/card";

export function CloudLogin() {
  const router = useRouter();
  const outcome = useSearchParams().get("auth");
  const notice =
    outcome === "linked"
      ? "Google is linked. Sign in with Google to continue."
      : outcome === "failed"
        ? "Google sign-in could not be completed."
        : "";
  const [busy, setBusy] = useState(true);
  const [message, setMessage] = useState("");
  const [recovery, setRecovery] = useState(false);
  const [replacement, setReplacement] = useState("");

  useEffect(() => {
    let cancelled = false;
    void readCloudSession()
      .then((session) => {
        if (!cancelled && session) router.replace("/today/");
      })
      .catch(() => {
        if (!cancelled) setMessage("The sign-in service is unavailable. Try again.");
      })
      .finally(() => {
        if (!cancelled) setBusy(false);
      });
    return () => {
      cancelled = true;
    };
  }, [router]);

  async function signIn(google: boolean, code?: string) {
    setBusy(true);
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
        return;
      }
      router.replace("/today/");
    } catch (error) {
      if (code && guestCreated) await cloudAction("/api/auth/sign-out").catch(() => {});
      setMessage(error instanceof Error ? error.message : "Sign-in failed.");
    } finally {
      setBusy(false);
    }
  }

  function recover(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const code = String(new FormData(event.currentTarget).get("code") ?? "").trim();
    void signIn(false, code);
  }

  return (
    <main className="grid min-h-dvh place-items-center px-6 py-12">
      <div className="absolute top-5 right-5">
        <ThemeToggle />
      </div>
      <Card className="w-full max-w-md">
        <CardHeader>
          <h1 className="text-3xl font-semibold tracking-tight">Welcome to Panam</h1>
          <CardDescription>Sign in with Google or use a guest account.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {(message || notice) && (
            <p role="status" className="text-sm">
              {message || notice}
            </p>
          )}
          {replacement ? (
            <>
              <p>Save your new recovery code before continuing.</p>
              <code className="block break-all">{replacement}</code>
              <Button onClick={() => router.replace("/today/")}>Continue to Panam</Button>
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
