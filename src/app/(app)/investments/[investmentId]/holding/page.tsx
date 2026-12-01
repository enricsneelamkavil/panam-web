import type { Metadata } from "next";

import { PlaceholderPage } from "@/components/placeholder-page";

export const metadata: Metadata = { title: "Match holding" };

export const dynamicParams = false;

export function generateStaticParams() {
  return [{ investmentId: "sample" }];
}

export default function Page() {
  return (
    <PlaceholderPage
      title="Match holding"
      route="/investments/[investmentId]/holding"
      phase="Phase 8"
      description="Attach an imported demat holding to an investment."
    />
  );
}
