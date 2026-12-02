import type { Metadata } from "next";

import { ReferencePlaceholder } from "@/components/reference-placeholder";

export const metadata: Metadata = { title: "Demat investment match" };

const fields = [{ key: "id", kind: "uuid", label: "candidate ID" }] as const;

export default function Page() {
  return (
    <ReferencePlaceholder
      title="Demat investment match"
      route="/email/demat/match/"
      phase="Phase 6"
      description="Match a parsed demat candidate to a holding."
      fields={fields}
      backHref="/email/demat/"
      backLabel="Back to Demat statements"
    />
  );
}
