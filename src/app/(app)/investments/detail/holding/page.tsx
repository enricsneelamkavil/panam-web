import type { Metadata } from "next";

import { ReferencePlaceholder } from "@/components/reference-placeholder";

export const metadata: Metadata = { title: "Email holding match" };

const fields = [{ key: "id", kind: "uuid", label: "holding candidate ID" }] as const;

export default function Page() {
  return (
    <ReferencePlaceholder
      title="Email holding match"
      route="/investments/detail/holding/"
      phase="Phase 6"
      description="Choose the holding an emailed update belongs to."
      fields={fields}
      backHref="/email/demat/"
      backLabel="Back to Demat statements"
    />
  );
}
