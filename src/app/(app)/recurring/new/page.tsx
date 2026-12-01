import type { Metadata } from "next";

import { PlaceholderPage } from "@/components/placeholder-page";

export const metadata: Metadata = { title: "Add recurring" };

export default function Page() {
  return (
    <PlaceholderPage
      title="Add recurring"
      route="/recurring/new"
      phase="Phase 6"
      description="Create a recurring payment or subscription template."
    />
  );
}
