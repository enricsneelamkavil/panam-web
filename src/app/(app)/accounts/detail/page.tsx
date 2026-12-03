import type { Metadata } from "next";
import { Suspense } from "react";

import { AccountDetail } from "@/components/accounts/account-detail";

export const metadata: Metadata = { title: "Account detail" };

export default function Page() {
  return (
    <Suspense
      fallback={
        <p role="status" aria-busy="true" className="text-sm text-muted-foreground">
          Loading…
        </p>
      }
    >
      <AccountDetail />
    </Suspense>
  );
}
