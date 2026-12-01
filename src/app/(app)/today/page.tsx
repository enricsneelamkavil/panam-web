import type { Metadata } from "next";

import { PlaceholderPage } from "@/components/placeholder-page";

export const metadata: Metadata = { title: "Today" };

export default function Page() {
  return (
    <PlaceholderPage
      title="Today"
      route="/today"
      phase="Phase 7"
      description="Salary-cycle summary, pinned balance, upcoming dues, categories, and account cards."
    />
  );
}
