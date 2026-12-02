import type { Metadata } from "next";

import { ReferencePlaceholder } from "@/components/reference-placeholder";

export const metadata: Metadata = { title: "Edit account" };

const fields = [{ key: "id", kind: "uuid", label: "account ID" }] as const;

export default function Page() {
  return (
    <ReferencePlaceholder
      title="Edit account"
      route="/accounts/detail/edit/"
      phase="Phase 4"
      description="Update account details and opening balance."
      fields={fields}
      backHref="/accounts/"
      backLabel="Back to Accounts"
    />
  );
}
