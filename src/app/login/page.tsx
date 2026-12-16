"use client";

import { useRouter } from "next/navigation";
import { Suspense, useEffect, useState, type FormEvent } from "react";

import { ThemeToggle } from "@/components/layout/theme-toggle";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader } from "@/components/ui/card";
import { GoogleSignInButton } from "@/components/google/google-sign-in-button";
import { useAppInit } from "@/state/app-init";

import { CloudLogin } from "@/components/google/cloud-login";
import { hostedIntegrationsDisabled } from "@/lib/hosted-integrations";
import { cloudAuthEnabled } from "@/lib/cloud-session";

export default function LoginPage() {
  return cloudAuthEnabled ? (
    <Suspense fallback={<p role="status">Opening sign-in…</p>}>
      <CloudLogin />
    </Suspense>
  ) : (
    <LocalLogin />
  );
}

function LocalLogin() {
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
        <div className="space-y-4 text-center" role="alert">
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
      <div className="absolute top-5 right-5">
        <ThemeToggle />
      </div>
      <Card className="w-full border-0 bg-transparent shadow-none">
        <CardHeader className="space-y-3">
          <span className="grid size-10 place-items-center rounded-md bg-primary font-semibold text-primary-foreground">
            P
          </span>
          <p className="text-xs text-muted-foreground">Personal finance · Panam</p>
          <h1 className="text-3xl font-semibold tracking-tight">Welcome to Panam</h1>
          <CardDescription>
            Manage your money on this device.
            {!hostedIntegrationsDisabled && " Use a Google profile or continue without an account."}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={onSubmit} className="space-y-4" noValidate>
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
