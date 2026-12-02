import type { Metadata } from "next";

import { ReferencePlaceholder } from "@/components/reference-placeholder";

export const metadata: Metadata = { title: "EMI detail" };

const fields = [{ key: "id", kind: "uuid", label: "EMI ID" }] as const;

export default function Page() {
  return (
    <ReferencePlaceholder
      title="EMI detail"
      route="/emi/detail/"
      phase="Phase 4"
      description="Installments and payment progress."
      fields={fields}
      backHref="/emi/"
      backLabel="Back to EMIs"
    />
  );
}
