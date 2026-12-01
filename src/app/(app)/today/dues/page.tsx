import type { Metadata } from "next";

import { PlaceholderPage } from "@/components/placeholder-page";

export const metadata: Metadata = { title: "Upcoming dues" };

export default function Page() {
  return (
    <PlaceholderPage
      title="Upcoming dues"
      route="/today/dues"
      phase="Phase 7"
      description="Every unpaid commitment due in the selected window."
    />
  );
}
