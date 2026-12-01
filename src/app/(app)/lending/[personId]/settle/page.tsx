import type { Metadata } from "next";

import { PlaceholderPage } from "@/components/placeholder-page";

export const metadata: Metadata = { title: "Settle up" };

export const dynamicParams = false;

export function generateStaticParams() {
  return [{ personId: "sample" }];
}

export default function Page() {
  return (
    <PlaceholderPage
      title="Settle up"
      route="/lending/[personId]/settle"
      phase="Phase 5"
      description="Settle all or part of a person's balance."
    />
  );
}
