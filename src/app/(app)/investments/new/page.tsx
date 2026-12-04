import type { Metadata } from "next";
import { InvestmentForm } from "@/components/investments/investment-form";
export const metadata: Metadata = { title: "Add investment" };
export default function Page() {
  return <InvestmentForm mode="create" />;
}
