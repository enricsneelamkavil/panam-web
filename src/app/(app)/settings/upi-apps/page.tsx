import type { Metadata } from "next";

import { PlaceholderPage } from "@/components/placeholder-page";

export const metadata: Metadata = { title: "UPI apps" };

export default function Page() {
  return (
    <PlaceholderPage
      title="UPI apps"
      route="/settings/upi-apps"
      phase="Phase 4"
      description="Spend grouped by UPI app."
    />
  );
}
