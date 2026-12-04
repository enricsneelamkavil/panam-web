import type { Metadata } from "next";
import { UpiAppsScreen } from "@/components/master-data/upi-apps-screen";
export const metadata: Metadata = { title: "UPI apps" };
export default function Page() {
  return <UpiAppsScreen />;
}
