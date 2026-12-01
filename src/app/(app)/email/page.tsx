import type { Metadata } from "next";

import { PlaceholderPage } from "@/components/placeholder-page";

export const metadata: Metadata = { title: "Email import" };

export default function Page() {
  return (
    <PlaceholderPage
      title="Email import"
      route="/email"
      phase="Phase 8"
      description="Gmail connection and the three import flows."
    />
  );
}
