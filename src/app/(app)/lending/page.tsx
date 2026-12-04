import type { Metadata } from "next";
import { PeopleScreen } from "@/components/lending/people-screen";
export const metadata: Metadata = { title: "Lending" };
export default function Page() {
  return <PeopleScreen />;
}
