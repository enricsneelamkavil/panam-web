import type { Metadata } from "next";
import { Suspense } from "react";
import { EmiNew } from "@/components/emi/emi-new";
export const metadata: Metadata = { title: "New EMI" };
export default function Page() {
  return (
    <Suspense fallback={<p className="text-sm">Loading…</p>}>
      <EmiNew />
    </Suspense>
  );
}
