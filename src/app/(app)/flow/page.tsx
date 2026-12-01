import type { Metadata } from "next";

import { PlaceholderPage } from "@/components/placeholder-page";

export const metadata: Metadata = { title: "Flow" };

export default function Page() {
  return (
    <PlaceholderPage
      title="Flow"
      route="/flow"
      phase="Phase 4"
      description="Transaction list with day grouping, filters, and search entry points."
    />
  );
}
