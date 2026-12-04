import type { Metadata } from "next";
import { CardDetail } from "@/components/cards/card-detail";
export const metadata: Metadata = { title: "Credit card detail" };
export default function Page() {
  return <CardDetail />;
}
