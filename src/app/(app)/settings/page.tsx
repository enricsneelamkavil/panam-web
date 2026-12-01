import type { Metadata } from "next";

import { PlaceholderPage } from "@/components/placeholder-page";

export const metadata: Metadata = { title: "Settings" };

export default function Page() {
  return (
    <PlaceholderPage
      title="Settings"
      route="/settings"
      phase="Phase 3"
      description="Preferences, categories, merchants, UPI apps, and dashboard layout."
    />
  );
}
