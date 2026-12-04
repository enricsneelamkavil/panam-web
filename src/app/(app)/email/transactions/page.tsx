import type { Metadata } from "next";
import { GmailPanel } from "@/components/google/gmail-panel";
import { StatementImportScreen } from "@/components/email/statement-import-screen";
export const metadata: Metadata = { title: "Gmail transaction import" };
export default function Page() {
  return (
    <>
      <GmailPanel mode="transaction" />
      <StatementImportScreen
        title="Gmail / local transaction import"
        source="gmail-local-fallback"
      />
    </>
  );
}
