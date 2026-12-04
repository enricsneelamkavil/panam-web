import type { Metadata } from "next";
import { EmiEdit } from "@/components/emi/emi-edit";
export const metadata: Metadata = { title: "Edit EMI" };
export default function Page() {
  return <EmiEdit />;
}
