import type { Metadata } from "next";

import { PlaceholderPage } from "@/components/placeholder-page";

export const metadata: Metadata = { title: "Profile" };

export default function Page() {
  return (
    <PlaceholderPage
      title="Profile"
      route="/profile"
      phase="Phase 3"
      description="Local profile, connected services, and backup entry points."
    />
  );
}
