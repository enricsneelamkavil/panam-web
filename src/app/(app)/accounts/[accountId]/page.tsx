import type { Metadata } from "next";

import { PlaceholderPage } from "@/components/placeholder-page";

export const metadata: Metadata = { title: "Account detail" };

export const dynamicParams = false;

export function generateStaticParams() {
  return [{ accountId: "sample" }];
}

export default function Page() {
  return (
    <PlaceholderPage
      title="Account detail"
      route="/accounts/[accountId]"
      phase="Phase 4"
      description="Balance history and account transactions."
    />
  );
}
