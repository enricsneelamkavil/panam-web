import type { Metadata } from "next";
import { FlowScreen } from "@/components/transactions/flow-screen";
export const metadata: Metadata = { title: "Flow" };
export default function Page() { return <FlowScreen />; }
