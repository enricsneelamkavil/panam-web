import type { Metadata } from "next";

import { PlaceholderPage } from "@/components/placeholder-page";

export const metadata: Metadata = { title: "Demat statements" };

export default function Page() {
  return (
    <PlaceholderPage
      title="Demat statements"
      route="/email/demat"
      phase="Phase 8"
      description="Extract holdings from demat statements."
    />
  );
}
