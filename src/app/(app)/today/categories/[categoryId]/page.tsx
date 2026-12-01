import type { Metadata } from "next";

import { PlaceholderPage } from "@/components/placeholder-page";

export const metadata: Metadata = { title: "Category breakdown" };

export const dynamicParams = false;

export function generateStaticParams() {
  return [{ categoryId: "sample" }];
}

export default function Page() {
  return (
    <PlaceholderPage
      title="Category breakdown"
      route="/today/categories/[categoryId]"
      phase="Phase 7"
      description="Category totals for the active period."
    />
  );
}
