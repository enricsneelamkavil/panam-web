import type { Metadata } from "next";
import { LoanDetail } from "@/components/loans/loan-detail";
export const metadata: Metadata = { title: "Loan detail" };
export default function Page() {
  return <LoanDetail />;
}
