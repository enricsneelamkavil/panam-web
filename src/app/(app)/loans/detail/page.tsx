import type { Metadata } from "next";

import { ReferencePlaceholder } from "@/components/reference-placeholder";

export const metadata: Metadata = { title: "Loan detail" };

const fields = [{ key: "id", kind: "uuid", label: "loan ID" }] as const;

export default function Page() {
  return (
    <ReferencePlaceholder
      title="Loan detail"
      route="/loans/detail/"
      phase="Phase 5"
      description="Installment schedule and remaining balance."
      fields={fields}
      backHref="/loans/"
      backLabel="Back to Loans"
    />
  );
}
