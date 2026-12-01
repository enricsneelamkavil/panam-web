import type { Metadata } from "next";

import { PlaceholderPage } from "@/components/placeholder-page";

export const metadata: Metadata = { title: "Search" };

export default function Page() {
  return (
    <PlaceholderPage
      title="Search"
      route="/flow/search"
      phase="Phase 4"
      description="Search across notes, merchants, categories, and derived events."
    />
  );
}
