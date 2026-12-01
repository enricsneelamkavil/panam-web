import type { Metadata } from "next";

import { PlaceholderPage } from "@/components/placeholder-page";

export const metadata: Metadata = { title: "Edit EMI" };

export const dynamicParams = false;

export function generateStaticParams() {
  return [{ emiId: "sample" }];
}

export default function Page() {
  return (
    <PlaceholderPage
      title="Edit EMI"
      route="/emi/[emiId]/edit"
      phase="Phase 6"
      description="Edit an EMI template."
    />
  );
}
