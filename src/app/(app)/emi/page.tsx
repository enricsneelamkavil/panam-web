import type { Metadata } from "next";

import { PlaceholderPage } from "@/components/placeholder-page";

export const metadata: Metadata = { title: "EMI" };

export default function Page() {
  return (
    <PlaceholderPage
      title="EMI"
      route="/emi"
      phase="Phase 6"
      description="Credit-card EMI schedules."
    />
  );
}
