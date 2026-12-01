import type { Metadata } from "next";

import { PlaceholderPage } from "@/components/placeholder-page";

export const metadata: Metadata = { title: "Investment detail" };

export const dynamicParams = false;

export function generateStaticParams() {
  return [{ investmentId: "sample" }];
}

export default function Page() {
  return (
    <PlaceholderPage
      title="Investment detail"
      route="/investments/[investmentId]"
      phase="Phase 6"
      description="Contributions, invested value, and current valuation."
    />
  );
}
