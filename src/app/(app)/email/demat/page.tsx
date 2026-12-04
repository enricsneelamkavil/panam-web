import type { Metadata } from "next";

import { PlaceholderPage } from "@/components/placeholder-page";

export const metadata: Metadata = { title: "Demat statements" };

export default function Page() {
  return (
    <PlaceholderPage
      title="Demat statements"
      route="/email/demat"
      phase="Not available yet"
      description="Importing holdings from demat statements is not available yet."
    />
  );
}
