import type { Metadata } from "next";

import { ReferencePlaceholder } from "@/components/reference-placeholder";

export const metadata: Metadata = { title: "Category detail" };

const fields = [{ key: "id", kind: "uuid", label: "category ID" }] as const;

export default function Page() {
  return (
    <ReferencePlaceholder
      title="Category detail"
      route="/today/categories/"
      phase="Phase 7"
      description="Spend for one category in the active period."
      fields={fields}
      backHref="/today/"
      backLabel="Back to Today"
    />
  );
}
