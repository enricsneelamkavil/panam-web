import type { Metadata } from "next";

import { PlaceholderPage } from "@/components/placeholder-page";

export const metadata: Metadata = { title: "Investments" };

export default function Page() {
  return (
    <PlaceholderPage
      title="Investments"
      route="/investments"
      phase="Phase 6"
      description="Lumpsum and recurring investments with valuations."
    />
  );
}
