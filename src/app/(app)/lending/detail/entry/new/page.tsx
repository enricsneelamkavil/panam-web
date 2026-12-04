import type { Metadata } from "next";
import { Suspense } from "react";
import { LendingEntryNew } from "@/components/lending/lending-entry-new";
export const metadata: Metadata = { title: "Add lending entry" };
export default function Page() {
  return (
    <Suspense fallback={<p>Loading…</p>}>
      <LendingEntryNew />
    </Suspense>
  );
}
