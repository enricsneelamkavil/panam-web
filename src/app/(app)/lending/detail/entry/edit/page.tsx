import type { Metadata } from "next";
import { Suspense } from "react";
import { LendingEntryEdit } from "@/components/lending/lending-entry-edit";
export const metadata: Metadata = { title: "Edit lending entry" };
export default function Page() {
  return (
    <Suspense fallback={<p>Loading…</p>}>
      <LendingEntryEdit />
    </Suspense>
  );
}
