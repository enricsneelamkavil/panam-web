import type { Metadata } from "next";

import { PlaceholderPage } from "@/components/placeholder-page";

export const metadata: Metadata = { title: "Merchants" };

export default function Page() {
  return (
    <PlaceholderPage
      title="Merchants"
      route="/settings/merchants"
      phase="Phase 4"
      description="Merchant totals derived from transactions."
    />
  );
}
