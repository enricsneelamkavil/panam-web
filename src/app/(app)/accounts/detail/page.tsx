import type { Metadata } from "next";

import { ReferencePlaceholder } from "@/components/reference-placeholder";

export const metadata: Metadata = { title: "Account detail" };

const fields = [{ key: "id", kind: "uuid", label: "account ID" }] as const;

export default function Page() {
  return (
    <ReferencePlaceholder
      title="Account detail"
      route="/accounts/detail/"
      phase="Phase 4"
      description="Balance history and account transactions."
      fields={fields}
      backHref="/accounts/"
      backLabel="Back to Accounts"
    />
  );
}
