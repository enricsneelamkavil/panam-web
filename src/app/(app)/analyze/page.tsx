import type { Metadata } from "next";

import { PlaceholderPage } from "@/components/placeholder-page";

export const metadata: Metadata = { title: "Analyze" };

export default function Page() {
  return (
    <PlaceholderPage
      title="Analyze"
      route="/analyze"
      phase="Phase 7"
      description="Detailed analytics: range metrics, heat map, trends, and projections."
    />
  );
}
