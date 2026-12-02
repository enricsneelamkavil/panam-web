import type { Metadata } from "next";

import { ReferencePlaceholder } from "@/components/reference-placeholder";

export const metadata: Metadata = { title: "Edit EMI" };

const fields = [{ key: "id", kind: "uuid", label: "EMI ID" }] as const;

export default function Page() {
  return (
    <ReferencePlaceholder
      title="Edit EMI"
      route="/emi/detail/edit/"
      phase="Phase 4"
      description="Update the EMI plan and schedule."
      fields={fields}
      backHref="/emi/"
      backLabel="Back to EMIs"
    />
  );
}
