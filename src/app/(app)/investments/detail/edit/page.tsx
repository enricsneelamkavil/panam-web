import type { Metadata } from "next";
import { Suspense } from "react";
import { InvestmentEdit } from "@/components/investments/investment-edit";
export const metadata: Metadata = { title: "Edit investment" };
export default function Page() {
  return (
    <Suspense fallback={<p>Loading…</p>}>
      <InvestmentEdit />
    </Suspense>
  );
}
