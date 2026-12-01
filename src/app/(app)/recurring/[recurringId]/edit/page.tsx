import type { Metadata } from "next";

import { PlaceholderPage } from "@/components/placeholder-page";

export const metadata: Metadata = { title: "Edit recurring" };

export const dynamicParams = false;

export function generateStaticParams() {
  return [{ recurringId: "sample" }];
}

export default function Page() {
  return (
    <PlaceholderPage
      title="Edit recurring"
      route="/recurring/[recurringId]/edit"
      phase="Phase 6"
      description="Edit a recurring template."
    />
  );
}
