import type { Metadata } from "next";

import { PlaceholderPage } from "@/components/placeholder-page";

export const metadata: Metadata = { title: "EMI detail" };

export const dynamicParams = false;

export function generateStaticParams() {
  return [{ emiId: "sample" }];
}

export default function Page() {
  return (
    <PlaceholderPage
      title="EMI detail"
      route="/emi/[emiId]"
      phase="Phase 6"
      description="Installments and remaining amount for one EMI."
    />
  );
}
