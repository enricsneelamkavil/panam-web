import type { Metadata } from "next";

import { PlaceholderPage } from "@/components/placeholder-page";

export const metadata: Metadata = { title: "Recurring" };

export default function Page() {
  return (
    <PlaceholderPage
      title="Recurring"
      route="/recurring"
      phase="Phase 6"
      description="Subscriptions and bills with their generated occurrences."
    />
  );
}
