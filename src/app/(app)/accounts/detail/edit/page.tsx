import type { Metadata } from "next";
import { Suspense } from "react";

import { AccountEdit } from "@/components/accounts/account-edit";

export const metadata: Metadata = { title: "Edit account" };

export default function Page() {
  return (
    <Suspense
      fallback={
        <p role="status" aria-busy="true" className="text-sm text-muted-foreground">
          Loading…
        </p>
      }
    >
      <AccountEdit />
    </Suspense>
  );
}
