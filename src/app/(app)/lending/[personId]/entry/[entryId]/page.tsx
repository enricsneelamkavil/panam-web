import type { Metadata } from "next";

import { PlaceholderPage } from "@/components/placeholder-page";

export const metadata: Metadata = { title: "Edit lending entry" };

export const dynamicParams = false;

export function generateStaticParams() {
  return [{ personId: "sample", entryId: "sample" }];
}

export default function Page() {
  return (
    <PlaceholderPage
      title="Edit lending entry"
      route="/lending/[personId]/entry/[entryId]"
      phase="Phase 5"
      description="Edit one lending entry."
    />
  );
}
