"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { GoogleIdentityPanel } from "@/components/google/google-identity-panel";
import { PageHeader } from "../ui/finance";
import { Button } from "@/components/ui/button";
import { useAppInit } from "@/state/app-init";

export function ProfileScreen() {
  const app = useAppInit();
  const router = useRouter();
  const s = app.settings;
  return (
    <section className="mx-auto w-full max-w-3xl space-y-4">
      <PageHeader title="Personal profile" context="On this device" />
      <p className="text-sm text-muted-foreground">
        Your local workspace is available with or without a Google profile.
      </p>
      {app.status === "loading" ? <p>Loading…</p> : null}
      {app.status === "error" ? <p role="alert">Profile could not be loaded.</p> : null}
      {s ? (
        <div className="admin-section text-sm">
          <h2 className="font-semibold">Local preferences</h2>
          <p>
            {s.currency} · {s.timezone}
          </p>
          <p className="text-muted-foreground">
            Last updated {new Date(s.updatedAt).toLocaleString("en-IN")}
          </p>
        </div>
      ) : null}
      <div className="flex gap-2">
        <Button asChild variant="outline">
          <Link href="/settings">Settings</Link>
        </Button>
        <Button asChild variant="outline">
          <Link href="/backup">Backup</Link>
        </Button>
        <Button
          variant="outline"
          onClick={() => void app.logout().then(() => router.replace("/login/"))}
        >
          Return to sign-in
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        Returning to sign-in keeps your financial records on this device.
      </p>
      <GoogleIdentityPanel />
    </section>
  );
}
