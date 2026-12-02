import type { Metadata } from "next";

import { ReferencePlaceholder } from "@/components/reference-placeholder";

export const metadata: Metadata = { title: "Recurring detail" };

const fields = [{ key: "id", kind: "uuid", label: "recurring payment ID" }] as const;

export default function Page() {
  return (
    <ReferencePlaceholder
      title="Recurring detail"
      route="/recurring/detail/"
      phase="Phase 5"
      description="Upcoming occurrences and payment history."
      fields={fields}
      backHref="/recurring/"
      backLabel="Back to Recurring"
    />
  );
}
