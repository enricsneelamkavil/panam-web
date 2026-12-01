import type { Metadata } from "next";

import { PlaceholderPage } from "@/components/placeholder-page";

export const metadata: Metadata = { title: "Transaction detail" };

export const dynamicParams = false;

export function generateStaticParams() {
  return [{ transactionId: "sample" }];
}

export default function Page() {
  return (
    <PlaceholderPage
      title="Transaction detail"
      route="/flow/[transactionId]"
      phase="Phase 4"
      description="View and edit a single transaction."
    />
  );
}
