import type { Metadata } from "next";

import { PlaceholderPage } from "@/components/placeholder-page";

export const metadata: Metadata = { title: "Categories" };

export default function Page() {
  return (
    <PlaceholderPage
      title="Categories"
      route="/settings/categories"
      phase="Phase 4"
      description="Category list, ordering, icons, and colours."
    />
  );
}
