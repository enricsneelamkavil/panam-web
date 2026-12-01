import type { Metadata } from "next";

import { PlaceholderPage } from "@/components/placeholder-page";

export const metadata: Metadata = { title: "Add investment" };

export default function Page() {
  return (
    <PlaceholderPage
      title="Add investment"
      route="/investments/new"
      phase="Phase 6"
      description="Create a lumpsum or recurring investment."
    />
  );
}
