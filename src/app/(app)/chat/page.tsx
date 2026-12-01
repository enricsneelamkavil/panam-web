import type { Metadata } from "next";

import { PlaceholderPage } from "@/components/placeholder-page";

export const metadata: Metadata = { title: "Finance chat" };

export default function Page() {
  return (
    <PlaceholderPage
      title="Finance chat"
      route="/chat"
      phase="Phase 12 (deferred)"
      description="Read-only finance chat. Unreachable on iOS and out of v1 scope."
    />
  );
}
