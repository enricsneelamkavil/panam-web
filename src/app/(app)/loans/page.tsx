import type { Metadata } from "next";
import { LoanScreen } from "@/components/loans/loan-screen";
export const metadata: Metadata = { title: "Loans" };
export default function Page() {
  return <LoanScreen />;
}
