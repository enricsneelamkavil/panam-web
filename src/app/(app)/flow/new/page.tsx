import type { Metadata } from "next";

import { PlaceholderPage } from "@/components/placeholder-page";

export const metadata: Metadata = { title: "Add transaction" };

export default function Page() {
  return (
    <PlaceholderPage
      title="Add transaction"
      route="/flow/new"
      phase="Phase 4"
      description="The nine transaction types, splits, transfers, and multi-payment methods."
    />
  );
}
