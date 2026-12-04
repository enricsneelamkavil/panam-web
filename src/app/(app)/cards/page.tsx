import type { Metadata } from "next";
import { CardsList } from "@/components/cards/cards-list";
export const metadata: Metadata = { title: "Credit cards" };
export default function Page() {
  return <CardsList />;
}
