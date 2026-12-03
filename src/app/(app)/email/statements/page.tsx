import type { Metadata } from "next";
import { StatementImportScreen } from "@/components/email/statement-import-screen";
export const metadata: Metadata = { title: "Bank/card statement import" };
export default function Page() { return <StatementImportScreen title="Bank/card statement import" source="statement" />; }
