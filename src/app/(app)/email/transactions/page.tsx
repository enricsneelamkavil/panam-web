import type { Metadata } from "next";
import { StatementImportScreen } from "@/components/email/statement-import-screen";
export const metadata: Metadata = { title: "Gmail transaction import" };
export default function Page() { return <StatementImportScreen title="Gmail / local transaction import" source="gmail-local-fallback" />; }
