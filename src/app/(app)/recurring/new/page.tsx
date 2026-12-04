import type { Metadata } from "next";
import { RecurringForm } from "@/components/recurring/recurring-form";
export const metadata: Metadata = { title: "Add recurring" };
export default function Page() {
  return <RecurringForm mode="create" />;
}
