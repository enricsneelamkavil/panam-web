import type { Metadata } from "next";
import { Suspense } from "react";
import { TransactionNew } from "@/components/transactions/transaction-new";
export const metadata: Metadata = { title: "Add transaction" };
export default function Page() {
  return (
    <Suspense fallback={<p className="text-sm text-muted-foreground">Loading…</p>}>
      <TransactionNew />
    </Suspense>
  );
}
