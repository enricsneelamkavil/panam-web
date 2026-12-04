import type { Metadata } from "next";
import { EmiDetail } from "@/components/emi/emi-detail";
export const metadata: Metadata = { title: "EMI detail" };
export default function Page() {
  return <EmiDetail />;
}
