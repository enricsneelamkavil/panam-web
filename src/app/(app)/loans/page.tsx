import type { Metadata } from "next";

import { PlaceholderPage } from "@/components/placeholder-page";

export const metadata: Metadata = { title: "Loans" };

export default function Page() {
  return (
    <PlaceholderPage
      title="Loans"
      route="/loans"
      phase="Phase 6"
      description="Loan schedules and installment tracking."
    />
  );
}
