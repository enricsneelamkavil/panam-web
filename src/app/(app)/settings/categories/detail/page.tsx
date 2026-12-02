import type { Metadata } from "next";

import { ReferencePlaceholder } from "@/components/reference-placeholder";

export const metadata: Metadata = { title: "Edit category" };

const fields = [{ key: "id", kind: "uuid", label: "category ID" }] as const;

export default function Page() {
  return (
    <ReferencePlaceholder
      title="Edit category"
      route="/settings/categories/detail/"
      phase="Phase 6"
      description="Rename, recolor, or archive a category."
      fields={fields}
      backHref="/settings/categories/"
      backLabel="Back to Categories"
    />
  );
}
