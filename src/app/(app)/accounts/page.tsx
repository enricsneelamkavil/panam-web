import type { Metadata } from "next";

import { PlaceholderPage } from "@/components/placeholder-page";

export const metadata: Metadata = { title: "Accounts" };

export default function Page() {
  return (
    <PlaceholderPage
      title="Accounts"
      route="/accounts"
      phase="Phase 4"
      description="Bank, cash, wallet, and credit-card accounts."
    />
  );
}
