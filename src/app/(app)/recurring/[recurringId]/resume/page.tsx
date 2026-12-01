import type { Metadata } from "next";

import { PlaceholderPage } from "@/components/placeholder-page";

export const metadata: Metadata = { title: "Resume subscription" };

export const dynamicParams = false;

export function generateStaticParams() {
  return [{ recurringId: "sample" }];
}

export default function Page() {
  return (
    <PlaceholderPage
      title="Resume subscription"
      route="/recurring/[recurringId]/resume"
      phase="Phase 6"
      description="Resume a paused or cancelled subscription."
    />
  );
}
