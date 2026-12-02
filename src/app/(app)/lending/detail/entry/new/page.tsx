import type { Metadata } from "next";

import { ReferencePlaceholder } from "@/components/reference-placeholder";

export const metadata: Metadata = { title: "Add lending entry" };

const fields = [{ key: "personId", kind: "uuid", label: "person ID" }] as const;

export default function Page() {
  return (
    <ReferencePlaceholder
      title="Add lending entry"
      route="/lending/detail/entry/new/"
      phase="Phase 5"
      description="Record money lent, borrowed, or repaid."
      fields={fields}
      backHref="/lending/"
      backLabel="Back to Lending"
    />
  );
}
