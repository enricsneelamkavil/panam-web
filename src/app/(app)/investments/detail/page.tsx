import type { Metadata } from "next";
import { InvestmentDetail } from "@/components/investments/investment-detail";
export const metadata: Metadata = { title: "Investment detail" };
export default function Page() {
  return <InvestmentDetail />;
}
