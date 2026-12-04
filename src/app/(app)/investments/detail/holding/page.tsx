import type { Metadata } from "next";

import { ReferencePlaceholder } from "@/components/reference-placeholder";

export const metadata: Metadata = { title: "Email holding match" };

const fields = [{ key: "id", kind: "uuid", label: "holding candidate ID" }] as const;

export default function Page() {
  return (
    <ReferencePlaceholder
      title="Email holding match"
      route="/investments/detail/holding/"
      phase="Not available yet"
      description="Matching email updates to a holding is not available yet."
      fields={fields}
      backHref="/email/demat/"
      backLabel="Back to Demat statements"
    />
  );
}
