import type { Metadata } from "next";

import { ReferencePlaceholder } from "@/components/reference-placeholder";

export const metadata: Metadata = { title: "Edit lending entry" };

const fields = [
  { key: "personId", kind: "uuid", label: "person ID" },
  { key: "entryId", kind: "uuid", label: "entry ID" },
] as const;

export default function Page() {
  return (
    <ReferencePlaceholder
      title="Edit lending entry"
      route="/lending/detail/entry/edit/"
      phase="Phase 5"
      description="Update one lending entry."
      fields={fields}
      backHref="/lending/"
      backLabel="Back to Lending"
    />
  );
}
