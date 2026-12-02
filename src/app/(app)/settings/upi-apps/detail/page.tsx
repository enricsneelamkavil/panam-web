import type { Metadata } from "next";

import { ReferencePlaceholder } from "@/components/reference-placeholder";

export const metadata: Metadata = { title: "UPI app detail" };

const fields = [{ key: "app", kind: "text", label: "UPI app" }] as const;

export default function Page() {
  return (
    <ReferencePlaceholder
      title="UPI app detail"
      route="/settings/upi-apps/detail/"
      phase="Phase 6"
      description="Payment methods and transactions for one app."
      fields={fields}
      backHref="/settings/upi-apps/"
      backLabel="Back to UPI apps"
    />
  );
}
