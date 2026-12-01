import type { Metadata } from "next";

import { PlaceholderPage } from "@/components/placeholder-page";

export const metadata: Metadata = { title: "Card payment" };

export const dynamicParams = false;

export function generateStaticParams() {
  return [{ cardId: "sample" }];
}

export default function Page() {
  return (
    <PlaceholderPage
      title="Card payment"
      route="/cards/[cardId]/payment"
      phase="Phase 4"
      description="Bill payment or cash advance against a card."
    />
  );
}
