import type { Metadata } from "next";

import { PlaceholderPage } from "@/components/placeholder-page";

export const metadata: Metadata = { title: "Loan detail" };

export const dynamicParams = false;

export function generateStaticParams() {
  return [{ loanId: "sample" }];
}

export default function Page() {
  return (
    <PlaceholderPage
      title="Loan detail"
      route="/loans/[loanId]"
      phase="Phase 6"
      description="Installments and payment state for one loan."
    />
  );
}
