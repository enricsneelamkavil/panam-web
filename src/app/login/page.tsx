import type { Metadata } from "next";

import { PlaceholderPage } from "@/components/placeholder-page";

export const metadata: Metadata = { title: "Sign in" };

export default function LoginPage() {
  return (
    <main className="grid min-h-dvh place-items-center px-6 py-12">
      <PlaceholderPage
        title="Sign in"
        route="/login"
        description="Guest or Google entry point. Authentication is replaced by a local profile in v1, so this route becomes onboarding rather than an account system."
        phase="Phase 3 (app shell, lock, and onboarding)"
      />
    </main>
  );
}
