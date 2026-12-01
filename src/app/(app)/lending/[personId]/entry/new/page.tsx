import type { Metadata } from "next";

import { PlaceholderPage } from "@/components/placeholder-page";

export const metadata: Metadata = { title: "Add lending entry" };

export const dynamicParams = false;

export function generateStaticParams() {
  return [{ personId: "sample" }];
}

export default function Page() {
  return (
    <PlaceholderPage
      title="Add lending entry"
      route="/lending/[personId]/entry/new"
      phase="Phase 5"
      description="Record money lent, borrowed, or repaid."
    />
  );
}
