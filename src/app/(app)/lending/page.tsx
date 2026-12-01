import type { Metadata } from "next";

import { PlaceholderPage } from "@/components/placeholder-page";

export const metadata: Metadata = { title: "Lending" };

export default function Page() {
  return (
    <PlaceholderPage
      title="Lending"
      route="/lending"
      phase="Phase 5"
      description="Per-person ledger of money lent and borrowed."
    />
  );
}
