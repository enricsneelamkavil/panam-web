import type { Metadata } from "next";
import { InvestmentScreen } from "@/components/investments/investment-screen";
export const metadata: Metadata = { title: "Investments" };
export default function Page() {
  return <InvestmentScreen />;
}
