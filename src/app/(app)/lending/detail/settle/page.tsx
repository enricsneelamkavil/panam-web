import type { Metadata } from "next";
import { SettleUp } from "@/components/lending/settle-up";
export const metadata: Metadata = { title: "Settle up" };
export default function Page() {
  return <SettleUp />;
}
