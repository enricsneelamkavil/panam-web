import type { Metadata } from "next";

import { PlaceholderPage } from "@/components/placeholder-page";

export const metadata: Metadata = { title: "Dashboard layout" };

export default function Page() {
  return (
    <PlaceholderPage
      title="Dashboard layout"
      route="/settings/dashboard"
      phase="Phase 7"
      description="Reorder and hide dashboard sections."
    />
  );
}
