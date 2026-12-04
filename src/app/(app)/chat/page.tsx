import type { Metadata } from "next";

import { PlaceholderPage } from "@/components/placeholder-page";

export const metadata: Metadata = { title: "Finance chat" };

export default function Page() {
  return (
    <PlaceholderPage
      title="Finance chat"
      route="/chat"
      phase="Not available yet"
      description="Finance chat is not available yet."
    />
  );
}
