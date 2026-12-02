import type { Metadata } from "next";

import { ReferencePlaceholder } from "@/components/reference-placeholder";

export const metadata: Metadata = { title: "New EMI" };

const fields = [{ key: "id", kind: "uuid", label: "card ID" }] as const;

export default function Page() {
  return (
    <ReferencePlaceholder
      title="New EMI"
      route="/cards/detail/emi/new/"
      phase="Phase 4"
      description="Create an EMI plan for this card."
      fields={fields}
      backHref="/cards/"
      backLabel="Back to Cards"
    />
  );
}
