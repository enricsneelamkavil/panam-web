import type { Metadata } from "next";
import { ReplayScreen } from "@/components/replay/replay-screen";
export const metadata: Metadata = { title: "Monthly replay" };
export default function Page() {
  return <ReplayScreen />;
}
