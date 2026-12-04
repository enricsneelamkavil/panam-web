import type { Metadata } from "next";
import { DuesScreen } from "@/components/today/dues-screen";
export const metadata: Metadata = { title: "Upcoming dues" };
export default function Page() {
  return <DuesScreen />;
}
