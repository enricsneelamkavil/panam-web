import type { Metadata } from "next";

import { ReferencePlaceholder } from "@/components/reference-placeholder";

export const metadata: Metadata = { title: "Add card payment" };

const fields = [{ key: "id", kind: "uuid", label: "card ID" }] as const;

export default function Page() {
  return (
    <ReferencePlaceholder
      title="Add card payment"
      route="/cards/detail/payment/"
      phase="Phase 4"
      description="Record a bill payment or cash advance."
      fields={fields}
      backHref="/cards/"
      backLabel="Back to Cards"
    />
  );
}
