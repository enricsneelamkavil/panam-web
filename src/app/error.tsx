"use client";

import { useEffect } from "react";

import { Button } from "@/components/ui/button";

export default function ErrorBoundary({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    // Local-only logging. No financial data and no network calls (D-23).
    console.error("Unhandled route error", error.digest ?? "");
      if (process.env.NODE_ENV === "development") {
        // Development-only, privacy-safe diagnostics; never log app data/secrets.
        console.error("Panam route error details", {
          name: error.name,
          message: error.message,
          stack: error.stack ?? "",
          digest: error.digest ?? "",
        });
      }
  }, [error]);

  return (
    <main className="grid min-h-dvh place-items-center px-6 py-12">
      <div className="max-w-md space-y-4 text-center">
        <h1 className="text-2xl font-semibold tracking-tight">Something went wrong</h1>
        <p className="text-sm text-muted-foreground">
          The screen failed to render. Your local data has not been changed by this error.
        </p>
        <Button onClick={reset}>Try again</Button>
      </div>
    </main>
  );
}
