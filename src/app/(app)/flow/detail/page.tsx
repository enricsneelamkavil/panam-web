import type { Metadata } from "next";

import { ReferencePlaceholder } from "@/components/reference-placeholder";

export const metadata: Metadata = { title: "Transaction detail" };

const fields = [{ key: "id", kind: "uuid", label: "transaction ID" }] as const;

export default function Page() {
  return (
    <ReferencePlaceholder
      title="Transaction detail"
      route="/flow/detail/"
      phase="Phase 4"
      description="View and edit a single transaction."
      fields={fields}
      backHref="/flow/"
      backLabel="Back to Flow"
    />
  );
}
