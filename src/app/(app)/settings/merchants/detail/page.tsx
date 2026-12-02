import type { Metadata } from "next";

import { ReferencePlaceholder } from "@/components/reference-placeholder";

export const metadata: Metadata = { title: "Merchant detail" };

const fields = [{ key: "name", kind: "text", label: "merchant name" }] as const;

export default function Page() {
  return (
    <ReferencePlaceholder
      title="Merchant detail"
      route="/settings/merchants/detail/"
      phase="Phase 6"
      description="Transactions grouped by merchant."
      fields={fields}
      backHref="/settings/merchants/"
      backLabel="Back to Merchants"
    />
  );
}
