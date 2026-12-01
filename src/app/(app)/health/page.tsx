import type { Metadata } from "next";

import { PlaceholderPage } from "@/components/placeholder-page";

export const metadata: Metadata = { title: "Data health" };

export default function Page() {
  return (
    <PlaceholderPage
      title="Data health"
      route="/health"
      phase="Phase 2"
      description="Integrity checks, orphan repair, and event rebuild tools."
    />
  );
}
