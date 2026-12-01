import type { Metadata } from "next";

import { PlaceholderPage } from "@/components/placeholder-page";

export const metadata: Metadata = { title: "Transaction emails" };

export default function Page() {
  return (
    <PlaceholderPage
      title="Transaction emails"
      route="/email/transactions"
      phase="Phase 8"
      description="Review transactions parsed from bank alert emails."
    />
  );
}
