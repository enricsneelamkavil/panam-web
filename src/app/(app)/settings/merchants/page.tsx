import type { Metadata } from "next";
import { MerchantsScreen } from "@/components/master-data/merchants-screen";
export const metadata: Metadata = { title: "Merchants" };
export default function Page() {
  return <MerchantsScreen />;
}
