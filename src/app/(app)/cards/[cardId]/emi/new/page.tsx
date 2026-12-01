import type { Metadata } from "next";

import { PlaceholderPage } from "@/components/placeholder-page";

export const metadata: Metadata = { title: "Add EMI" };

export const dynamicParams = false;

export function generateStaticParams() {
  return [{ cardId: "sample" }];
}

export default function Page() {
  return (
    <PlaceholderPage
      title="Add EMI"
      route="/cards/[cardId]/emi/new"
      phase="Phase 6"
      description="Create a credit-card EMI and its schedule."
    />
  );
}
