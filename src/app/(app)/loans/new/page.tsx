import type { Metadata } from "next";
import { LoanForm } from "@/components/loans/loan-form";
export const metadata: Metadata = { title: "Add loan" };
export default function Page() {
  return <LoanForm mode="create" />;
}
