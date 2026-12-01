import type { Metadata } from "next";

import { PlaceholderPage } from "@/components/placeholder-page";

export const metadata: Metadata = { title: "Credit card" };

export const dynamicParams = false;

export function generateStaticParams() {
  return [{ cardId: "sample" }];
}

export default function Page() {
  return (
    <PlaceholderPage
      title="Credit card"
      route="/cards/[cardId]"
      phase="Phase 4"
      description="Statement period, utilisation, dues, and fee-waiver progress."
    />
  );
}
