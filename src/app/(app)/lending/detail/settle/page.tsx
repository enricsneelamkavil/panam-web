import type { Metadata } from "next";

import { ReferencePlaceholder } from "@/components/reference-placeholder";

export const metadata: Metadata = { title: "Settle up" };

const fields = [{ key: "id", kind: "uuid", label: "person ID" }] as const;

export default function Page() {
  return (
    <ReferencePlaceholder
      title="Settle up"
      route="/lending/detail/settle/"
      phase="Phase 5"
      description="Close the outstanding balance with one person."
      fields={fields}
      backHref="/lending/"
      backLabel="Back to Lending"
    />
  );
}
