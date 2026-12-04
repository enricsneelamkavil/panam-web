import type { Metadata } from "next";
import { DashboardSettings } from "@/components/today/dashboard-settings";
export const metadata: Metadata = { title: "Dashboard layout" };
export default function Page() {
  return <DashboardSettings />;
}
