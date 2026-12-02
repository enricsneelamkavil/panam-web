import type { Metadata } from "next";

import { ReferencePlaceholder } from "@/components/reference-placeholder";

export const metadata: Metadata = { title: "Edit investment" };

const fields = [{ key: "id", kind: "uuid", label: "investment ID" }] as const;

export default function Page() {
  return (
    <ReferencePlaceholder
      title="Edit investment"
      route="/investments/detail/edit/"
      phase="Phase 5"
      description="Update the holding and its contribution schedule."
      fields={fields}
      backHref="/investments/"
      backLabel="Back to Investments"
    />
  );
}
