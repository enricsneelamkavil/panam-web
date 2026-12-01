import type { Metadata } from "next";

import { PlaceholderPage } from "@/components/placeholder-page";

export const metadata: Metadata = { title: "UPI app detail" };

export const dynamicParams = false;

export function generateStaticParams() {
  return [{ app: "sample" }];
}

export default function Page() {
  return (
    <PlaceholderPage
      title="UPI app detail"
      route="/settings/upi-apps/[app]"
      phase="Phase 4"
      description="Transactions for one UPI app."
    />
  );
}
