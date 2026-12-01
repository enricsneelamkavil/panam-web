import type { Metadata } from "next";

import { PlaceholderPage } from "@/components/placeholder-page";

export const metadata: Metadata = { title: "Statement emails" };

export default function Page() {
  return (
    <PlaceholderPage
      title="Statement emails"
      route="/email/statements"
      phase="Phase 8"
      description="Review statement PDFs and reconcile their lines."
    />
  );
}
