import type { Metadata } from "next";

import { ReferencePlaceholder } from "@/components/reference-placeholder";

export const metadata: Metadata = { title: "Demat investment match" };

const fields = [{ key: "id", kind: "uuid", label: "candidate ID" }] as const;

export default function Page() {
  return (
    <ReferencePlaceholder
      title="Demat investment match"
      route="/email/demat/match/"
      phase="Not available yet"
      description="Matching statement holdings to investments is not available yet."
      fields={fields}
      backHref="/email/demat/"
      backLabel="Back to Demat statements"
    />
  );
}
