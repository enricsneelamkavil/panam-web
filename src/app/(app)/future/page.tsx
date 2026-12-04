import type { Metadata } from "next";
import { FutureScreen } from "@/components/future/future-screen";
export const metadata: Metadata = { title: "12-month outlook" };
export default function Page() {
  return <FutureScreen />;
}
