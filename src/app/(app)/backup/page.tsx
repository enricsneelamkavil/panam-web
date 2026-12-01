import type { Metadata } from "next";

import { PlaceholderPage } from "@/components/placeholder-page";

export const metadata: Metadata = { title: "Backup and restore" };

export default function Page() {
  return (
    <PlaceholderPage
      title="Backup and restore"
      route="/backup"
      phase="Phase 2/9"
      description="Local export and import, plus the Drive backup flow."
    />
  );
}
