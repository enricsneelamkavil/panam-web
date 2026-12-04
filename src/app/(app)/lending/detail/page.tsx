import type { Metadata } from "next";
import { PersonDetail } from "@/components/lending/person-detail";
export const metadata: Metadata = { title: "Person detail" };
export default function Page() {
  return <PersonDetail />;
}
