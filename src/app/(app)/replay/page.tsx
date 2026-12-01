import type { Metadata } from "next";

import { PlaceholderPage } from "@/components/placeholder-page";

export const metadata: Metadata = { title: "Monthly replay" };

export default function Page() {
  return (
    <PlaceholderPage
      title="Monthly replay"
      route="/replay"
      phase="Phase 7"
      description="A month-in-review report with insights."
    />
  );
}
