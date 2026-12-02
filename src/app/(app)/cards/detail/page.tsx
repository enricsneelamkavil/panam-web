import type { Metadata } from "next";

import { ReferencePlaceholder } from "@/components/reference-placeholder";

export const metadata: Metadata = { title: "Credit card detail" };

const fields = [{ key: "id", kind: "uuid", label: "card ID" }] as const;

export default function Page() {
  return (
    <ReferencePlaceholder
      title="Credit card detail"
      route="/cards/detail/"
      phase="Phase 4"
      description="Statement cycle, utilization, and card transactions."
      fields={fields}
      backHref="/cards/"
      backLabel="Back to Cards"
    />
  );
}
