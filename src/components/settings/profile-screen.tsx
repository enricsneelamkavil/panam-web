"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { GoogleIdentityPanel } from "@/components/google/google-identity-panel";
import { Button } from "@/components/ui/button";
import { useAppInit } from "@/state/app-init";

export function ProfileScreen() {
  const app = useAppInit(); const router = useRouter(); const s = app.settings;
  return <section className="mx-auto w-full max-w-3xl space-y-4"><h1 className="text-2xl font-semibold">Local profile</h1><p className="text-sm text-muted-foreground">Panam Web 0.1.0; local-first; no backend; no cloud identity; no invented personal fields. Single settings row `app`.</p>{app.status === "loading" ? <p>Loading…</p> : null}{app.status === "error" ? <p role="alert">Profile could not be loaded.</p> : null}{s ? <div className="rounded-lg border p-3 text-sm"><p>Onboarding completed: {String(s.onboardingCompleted)}</p><p>Settings id: app; timezone {s.timezone}; currency {s.currency}; AI provider {s.aiProvider}</p><p>Updated at {s.updatedAt}</p></div> : null}<div className="flex gap-2"><Button asChild variant="outline"><Link href="/settings">Settings</Link></Button><Button asChild variant="outline"><Link href="/backup">Backup</Link></Button><Button variant="outline" onClick={()=>void app.logout().then(()=>router.replace("/login/"))}>Logout / return to gate</Button></div><p className="text-xs text-muted-foreground">No secrets, OAuth tokens, PDF passwords, or profile photos displayed/stored here. Logout does not delete local data or clear secrets. No FP-1.3 app lock; no FP-14 integrations.</p><GoogleIdentityPanel /></section>;
}
