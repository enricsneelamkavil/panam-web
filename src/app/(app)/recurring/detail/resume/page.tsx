import type { Metadata } from "next";
import { RecurringResume } from "@/components/recurring/recurring-resume";
export const metadata: Metadata = { title: "Resume recurring" };
export default function Page() {
  return <RecurringResume />;
}
