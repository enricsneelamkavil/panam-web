import type { Metadata } from "next";

import { ReferencePlaceholder } from "@/components/reference-placeholder";

export const metadata: Metadata = { title: "Investment detail" };

const fields = [{ key: "id", kind: "uuid", label: "investment ID" }] as const;

export default function Page() {
  return (
    <ReferencePlaceholder
      title="Investment detail"
      route="/investments/detail/"
      phase="Phase 5"
      description="Holding value, contributions, and returns."
      fields={fields}
      backHref="/investments/"
      backLabel="Back to Investments"
    />
  );
}
