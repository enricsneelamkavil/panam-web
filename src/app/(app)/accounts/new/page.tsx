import type { Metadata } from "next";

import { PlaceholderPage } from "@/components/placeholder-page";

export const metadata: Metadata = { title: "Add account" };

export default function Page() {
  return (
    <PlaceholderPage
      title="Add account"
      route="/accounts/new"
      phase="Phase 4"
      description="Create an account with its opening balance."
    />
  );
}
