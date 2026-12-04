import type { Metadata } from "next";
import { Suspense } from "react";
import { LoanEdit } from "@/components/loans/loan-edit";
export const metadata: Metadata = { title: "Edit loan" };
export default function Page() {
  return (
    <Suspense fallback={<p>Loading…</p>}>
      <LoanEdit />
    </Suspense>
  );
}
