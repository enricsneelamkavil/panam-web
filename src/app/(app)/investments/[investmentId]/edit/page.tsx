import type { Metadata } from "next";

import { PlaceholderPage } from "@/components/placeholder-page";

export const metadata: Metadata = { title: "Edit investment" };

export const dynamicParams = false;

export function generateStaticParams() {
  return [{ investmentId: "sample" }];
}

export default function Page() {
  return (
    <PlaceholderPage
      title="Edit investment"
      route="/investments/[investmentId]/edit"
      phase="Phase 6"
      description="Edit an investment template."
    />
  );
}
