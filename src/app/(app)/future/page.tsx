import type { Metadata } from "next";

import { PlaceholderPage } from "@/components/placeholder-page";

export const metadata: Metadata = { title: "12-month outlook" };

export default function Page() {
  return (
    <PlaceholderPage
      title="12-month outlook"
      route="/future"
      phase="Phase 7"
      description="Projected commitments for the next twelve months."
    />
  );
}
