import type { Metadata } from "next";

import { ReferencePlaceholder } from "@/components/reference-placeholder";

export const metadata: Metadata = { title: "Edit recurring" };

const fields = [{ key: "id", kind: "uuid", label: "recurring payment ID" }] as const;

export default function Page() {
  return (
    <ReferencePlaceholder
      title="Edit recurring"
      route="/recurring/detail/edit/"
      phase="Phase 5"
      description="Update amount, cadence, and autopay."
      fields={fields}
      backHref="/recurring/"
      backLabel="Back to Recurring"
    />
  );
}
