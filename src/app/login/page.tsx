"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader } from "@/components/ui/card";
import { GoogleSignInButton } from "@/components/google/google-sign-in-button";
import { useAppInit } from "@/state/app-init";

export default function LoginPage() {
  const router = useRouter();
  const appInit = useAppInit();
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    if (appInit.status === "ready" && appInit.onboardingCompleted) {
      router.replace("/today/");
    }
  }, [appInit.onboardingCompleted, appInit.status, router]);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setErrorMessage(null);

    const result = await appInit.completeOnboarding();
    if (!result.ok) {
      setErrorMessage(result.error.message);
      setSubmitting(false);
      return;
    }

    router.replace("/today/");
    setSubmitting(false);
  }

  if (appInit.status === "loading") {
    return (
      <main className="grid min-h-dvh place-items-center px-6 py-12">
        <p role="status" aria-live="polite" className="text-sm text-muted-foreground">
          Opening Panam…
        </p>
      </main>
    );
  }

  if (appInit.status === "error") {
    return (
      <main className="grid min-h-dvh place-items-center px-6 py-12">
        <div className="max-w-md space-y-4 text-center" role="alert">
          <h1 className="text-2xl font-semibold tracking-tight">Could not open local data</h1>
          <p className="text-sm text-muted-foreground">
            {appInit.errorMessage ?? "Local storage could not be opened."} Your local data has not
            been changed.
          </p>
          <Button type="button" onClick={appInit.reload}>
            Try again
          </Button>
        </div>
      </main>
    );
  }

  return (
    <main className="grid min-h-dvh place-items-center px-6 py-12">
      <Card className="w-full max-w-md">
        <CardHeader className="space-y-1">
          <p className="text-sm font-medium text-muted-foreground">Welcome to Panam</p>
          <h1 className="text-2xl font-semibold tracking-tight">Set up your local profile</h1>
          <CardDescription>
            Panam is local-first. No mandatory online account or backend is required. Existing local
            data is preserved.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={onSubmit} className="space-y-4" noValidate>
            <div className="rounded-md border bg-muted/30 p-3 text-sm text-muted-foreground">
              <p className="font-medium text-foreground">Local profile</p>
              <p className="mt-1">
                Your finances stay on this device. No online account creation is required.
              </p>
            </div>

            <GoogleSignInButton
              onSignedIn={async () => {
                const result = await appInit.completeOnboarding();
                if (!result.ok) {
                  setErrorMessage(result.error.message);
                  return;
                }
                router.replace("/today/");
              }}
            />
            {errorMessage ? (
              <p role="alert" className="text-sm text-destructive">
                {errorMessage}
              </p>
            ) : null}

            <Button type="submit" className="w-full" disabled={submitting || appInit.restoring}>
              {submitting ? "Saving…" : "Continue without an account"}
            </Button>
          </form>
        </CardContent>
      </Card>
    </main>
  );
}
