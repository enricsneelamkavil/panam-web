import type { Metadata } from "next";
import { Suspense } from "react";
import { RecurringEdit } from "@/components/recurring/recurring-edit";
export const metadata: Metadata = { title: "Edit recurring" };
export default function Page() {
  return (
    <Suspense fallback={<p>Loading…</p>}>
      <RecurringEdit />
    </Suspense>
  );
}
