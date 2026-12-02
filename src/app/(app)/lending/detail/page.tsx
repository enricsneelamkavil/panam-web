import type { Metadata } from "next";

import { ReferencePlaceholder } from "@/components/reference-placeholder";

export const metadata: Metadata = { title: "Person detail" };

const fields = [{ key: "id", kind: "uuid", label: "person ID" }] as const;

export default function Page() {
  return (
    <ReferencePlaceholder
      title="Person detail"
      route="/lending/detail/"
      phase="Phase 5"
      description="Ledger and outstanding balance for one person."
      fields={fields}
      backHref="/lending/"
      backLabel="Back to Lending"
    />
  );
}
