import type { Metadata } from "next";
import { EmiList } from "@/components/emi/emi-list";
export const metadata: Metadata = { title: "EMI" };
export default function Page() {
  return <EmiList />;
}
