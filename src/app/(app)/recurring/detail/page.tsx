import type { Metadata } from "next";
import { RecurringDetail } from "@/components/recurring/recurring-detail";
export const metadata: Metadata = { title: "Recurring detail" };
export default function Page() {
  return <RecurringDetail />;
}
