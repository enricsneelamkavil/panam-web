import type { Metadata } from "next";

import { PlaceholderPage } from "@/components/placeholder-page";

export const metadata: Metadata = { title: "Recurring detail" };

export const dynamicParams = false;

export function generateStaticParams() {
  return [{ recurringId: "sample" }];
}

export default function Page() {
  return (
    <PlaceholderPage
      title="Recurring detail"
      route="/recurring/[recurringId]"
      phase="Phase 6"
      description="Occurrences, payments, pauses, and cancellation."
    />
  );
}
