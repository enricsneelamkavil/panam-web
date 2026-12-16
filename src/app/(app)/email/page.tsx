import { hostedIntegrationsDisabled } from "@/lib/hosted-integrations";
import Link from "next/link";
import type { Metadata } from "next";
import { FinancialImports } from "@/components/email/financial-imports";
import { UpstoxPanel } from "@/components/google/upstox-panel";
export const metadata: Metadata = { title: "Financial Imports" };
export default function Page() {
  return (
    <section className="space-y-5">
      <FinancialImports />
      {hostedIntegrationsDisabled ? (
        <p className="text-sm text-muted-foreground">
          Hosted integrations are disabled in this build.
        </p>
      ) : (
        <>
          <div className="divide-y rounded-lg border bg-card">
            {[
              ["Google Drive", "Discover, export or restore private backups.", "/backup/#drive"],
              ["Google profile", "Manage the identity used on this device.", "/profile/"],
            ].map(([title, hint, href]) => (
              <Link key={title} href={href!} className="block p-4 hover:bg-muted">
                <strong className="text-sm">{title} →</strong>
                <p className="text-xs text-muted-foreground">{hint}</p>
              </Link>
            ))}
          </div>
          <UpstoxPanel />
        </>
      )}
    </section>
  );
}
