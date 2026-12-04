import type { Metadata } from "next";
import { MerchantsScreen } from "@/components/master-data/merchants-screen";
export const metadata: Metadata = { title: "Merchant detail" };
export default function Page() {
  return <MerchantsScreen />;
}
