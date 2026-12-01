import type { Metadata } from "next";

import { PlaceholderPage } from "@/components/placeholder-page";

export const metadata: Metadata = { title: "Person ledger" };

export const dynamicParams = false;

export function generateStaticParams() {
  return [{ personId: "sample" }];
}

export default function Page() {
  return (
    <PlaceholderPage
      title="Person ledger"
      route="/lending/[personId]"
      phase="Phase 5"
      description="Entries and net balance for one person."
    />
  );
}
