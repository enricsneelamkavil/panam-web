import type { Metadata } from "next";

import { PlaceholderPage } from "@/components/placeholder-page";

export const metadata: Metadata = { title: "Merchant detail" };

export const dynamicParams = false;

export function generateStaticParams() {
  return [{ name: "sample" }];
}

export default function Page() {
  return (
    <PlaceholderPage
      title="Merchant detail"
      route="/settings/merchants/[name]"
      phase="Phase 4"
      description="Transactions for one merchant."
    />
  );
}
