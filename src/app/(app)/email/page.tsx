import { cloudAuthEnabled } from "@/lib/cloud-session";
import Link from "next/link";
import { PageHeader } from "@/components/ui/finance";
import { UpstoxPanel } from "@/components/google/upstox-panel";
export const metadata = { title: "Integrations" };
export default function Page() {
  return (
    <section className="mx-auto max-w-3xl space-y-5">
      <PageHeader title="Integrations" context="Connected services" />
      <p className="text-sm text-muted-foreground">
        Choose a service to review its permissions and actions. Your Google profile is managed
        separately.
      </p>
      <div className="divide-y rounded-lg border bg-card">
        {[
          ["Google Drive", "Discover, export or restore private backups.", "/backup/#drive"],
          [
            "Gmail transactions",
            "Find transaction messages or review a local file.",
            "/email/transactions/",
          ],
          [
            "Gmail statements",
            "Read statement attachments and review entries before import.",
            "/email/statements/",
          ],
          ["Google profile", "Manage the identity used on this device.", "/profile/"],
        ].map(([title, hint, href]) => (
          <Link key={title} href={href!} className="block p-4 hover:bg-muted">
            <strong className="text-sm">{title} →</strong>
            <p className="text-xs text-muted-foreground">{hint}</p>
          </Link>
        ))}
      </div>
      {!cloudAuthEnabled && <UpstoxPanel />}
    </section>
  );
}
