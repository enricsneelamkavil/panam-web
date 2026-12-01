import type { Metadata } from "next";

import { PlaceholderPage } from "@/components/placeholder-page";

export const metadata: Metadata = { title: "Add loan" };

export default function Page() {
  return (
    <PlaceholderPage
      title="Add loan"
      route="/loans/new"
      phase="Phase 6"
      description="Create a loan and generate its installment schedule."
    />
  );
}
