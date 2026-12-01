import type { Metadata } from "next";

import { PlaceholderPage } from "@/components/placeholder-page";

export const metadata: Metadata = { title: "Edit account" };

export const dynamicParams = false;

export function generateStaticParams() {
  return [{ accountId: "sample" }];
}

export default function Page() {
  return (
    <PlaceholderPage
      title="Edit account"
      route="/accounts/[accountId]/edit"
      phase="Phase 4"
      description="Edit account metadata without breaking history."
    />
  );
}
