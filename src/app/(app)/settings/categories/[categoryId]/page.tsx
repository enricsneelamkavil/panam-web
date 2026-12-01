import type { Metadata } from "next";

import { PlaceholderPage } from "@/components/placeholder-page";

export const metadata: Metadata = { title: "Edit category" };

export const dynamicParams = false;

export function generateStaticParams() {
  return [{ categoryId: "sample" }];
}

export default function Page() {
  return (
    <PlaceholderPage
      title="Edit category"
      route="/settings/categories/[categoryId]"
      phase="Phase 4"
      description="Rename, re-icon, and recolour a category."
    />
  );
}
