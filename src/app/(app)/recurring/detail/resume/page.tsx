import type { Metadata } from "next";

import { ReferencePlaceholder } from "@/components/reference-placeholder";

export const metadata: Metadata = { title: "Resume subscription" };

const fields = [{ key: "id", kind: "uuid", label: "recurring payment ID" }] as const;

export default function Page() {
  return (
    <ReferencePlaceholder
      title="Resume subscription"
      route="/recurring/detail/resume/"
      phase="Phase 5"
      description="Restart a paused recurring payment."
      fields={fields}
      backHref="/recurring/"
      backLabel="Back to Recurring"
    />
  );
}
