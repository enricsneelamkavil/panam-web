import type { Metadata } from "next";
import { Suspense } from "react";
import { FlowScreen } from "@/components/transactions/flow-screen";
export const metadata: Metadata = { title: "Transactions" };
export default function Page() {
  return (
    <Suspense fallback={<p className="text-sm text-muted-foreground">Loading…</p>}>
      <FlowScreen />
    </Suspense>
  );
}
