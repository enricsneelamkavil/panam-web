"use client";
import Link from "next/link";
import { useState, useEffect } from "react";

import { PageHeader } from "../ui/finance";
import { cloudAuthEnabled } from "@/lib/cloud-session";
import { GoogleIdentityPanel } from "@/components/google/google-identity-panel";
import { AppLockSettings } from "@/components/layout/app-lock";
import { ThemeToggle } from "@/components/layout/theme-toggle";
import type { Settings, SettingsPatch } from "@/domain/models/supporting";
import { runUnitOfWork } from "@/data/repositories/unit-of-work";
import { useAppInit } from "@/state/app-init";
import { useRepoContext } from "@/state/use-repo-context";

const inputClass = "w-full rounded-md border bg-background px-3 py-2 text-sm";

const groups = [
  "Preferences",
  "Money & accounts",
  "Organization",
  "Automation",
  "Connections",
  "Data & backup",
  "Security",
  "Profile",
] as const;

export function SettingsScreen() {
  const app = useAppInit();
  const ctx = useRepoContext();
  const settings = app.settings;
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [group, setGroup] = useState("Preferences");

  useEffect(() => {
    function followHash() {
      const group = groups.find(
        (g) => g.toLowerCase().replaceAll(" ", "-") === location.hash.slice(1),
      );
      setGroup(group ?? "Preferences");
    }
    followHash();
    window.addEventListener("hashchange", followHash);
    return () => window.removeEventListener("hashchange", followHash);
  }, []);
  async function save(patch: SettingsPatch) {
    if (!ctx) return;
    setSaving(true);
    setMessage(null);
    try {
      await runUnitOfWork(ctx, (uow) => uow.settings.update(patch));
      app.reload();
      setMessage("Saved.");
    } catch {
      setMessage("Could not save settings; existing data unchanged.");
    } finally {
      setSaving(false);
    }
  }
  if (app.status === "loading" || !settings)
    return <p className="text-sm text-muted-foreground">Loading…</p>;
  if (app.status === "error") return <p role="alert">Settings could not be loaded.</p>;
  return (
    <section className="w-full max-w-3xl space-y-4">
      <PageHeader title="Settings" context="Your workspace" />
      <div className="grid items-start gap-6 md:grid-cols-[11rem_minmax(0,1fr)]">
        <nav className="flex flex-wrap gap-1 md:flex-col" aria-label="Settings groups">
          {groups.map((g) => (
            <button
              key={g}
              aria-pressed={group === g}
              className={`rounded-md px-3 py-2 text-left text-sm ${group === g ? "bg-accent font-semibold" : "text-muted-foreground hover:bg-muted"}`}
              onClick={() => {
                location.hash = g.toLowerCase().replaceAll(" ", "-");
                setGroup(g);
              }}
            >
              {g}
            </button>
          ))}
        </nav>
        <div className="min-w-0 space-y-4">
          {message && <p role="status">{message}</p>}
          {saving && <p role="status">Saving…</p>}
          {group === "Preferences" && (
            <Card title="Appearance and privacy">
              <div className="flex flex-wrap items-center gap-3">
                <span className="text-sm">Theme</span>
                <ThemeToggle />
                <span className="text-xs text-muted-foreground">Light or dark appearance</span>
              </div>
              <Check
                label="Hide amounts on Overview"
                checked={settings.amountsHidden}
                onChange={(v) => void save({ amountsHidden: v })}
              />
              <Check
                label="Hide automatic recurring transactions"
                checked={settings.hideAutoRecurringTransactions}
                onChange={(v) => void save({ hideAutoRecurringTransactions: v })}
              />
              <p className="text-xs text-muted-foreground">
                Your recurring-filter preference is saved. The ledger cannot yet distinguish
                automatically recorded items.
              </p>
            </Card>
          )}
          {group === "Money & accounts" && (
            <Card title="Financial period and salary cycle">
              <label className="block text-sm">
                Salary day mode
                <select
                  className={inputClass}
                  value={settings.salaryDayMode}
                  onChange={(e) =>
                    void save({ salaryDayMode: e.target.value as Settings["salaryDayMode"] })
                  }
                >
                  <option value="first">first</option>
                  <option value="last">last</option>
                  <option value="custom">custom</option>
                </select>
              </label>
              <label className="block text-sm">
                Salary day (1–31, clamped)
                <input
                  className={inputClass}
                  type="number"
                  min={1}
                  max={31}
                  value={settings.salaryDay}
                  onChange={(e) => void save({ salaryDay: clamp(Number(e.target.value), 1, 31) })}
                />
              </label>
              <p className="text-xs text-muted-foreground">
                Used by Overview and Insights when you choose Salary cycle.
              </p>
              <p className="text-xs">
                Timezone {settings.timezone}; currency {settings.currency}; INR-only.
              </p>
              <Link href="/accounts/" className="text-sm text-primary underline">
                Manage accounts
              </Link>
            </Card>
          )}
          {group === "Automation" && (
            <Card title="Notifications & automation">
              <label className="block text-sm">
                Autopay hour (0–23, default 6)
                <input
                  className={inputClass}
                  type="number"
                  min={0}
                  max={23}
                  value={settings.autopayHour}
                  onChange={(e) => void save({ autopayHour: clamp(Number(e.target.value), 0, 23) })}
                />
              </label>
              <p className="text-xs text-muted-foreground">
                Autopay checks eligible schedules when Panam opens.
              </p>
              <Check
                label="Daily reminder enabled (default off)"
                checked={settings.dailyReminderEnabled}
                onChange={(v) => void save({ dailyReminderEnabled: v })}
              />
              <div className="grid grid-cols-2 gap-2">
                <label className="text-sm">
                  Reminder hour
                  <input
                    className={inputClass}
                    type="number"
                    min={0}
                    max={23}
                    value={settings.dailyReminderHour}
                    onChange={(e) =>
                      void save({ dailyReminderHour: clamp(Number(e.target.value), 0, 23) })
                    }
                  />
                </label>
                <label className="text-sm">
                  Reminder minute
                  <input
                    className={inputClass}
                    type="number"
                    min={0}
                    max={59}
                    value={settings.dailyReminderMinute}
                    onChange={(e) =>
                      void save({ dailyReminderMinute: clamp(Number(e.target.value), 0, 59) })
                    }
                  />
                </label>
              </div>
              <p className="text-xs text-muted-foreground">
                Browser reminders require permission and an open app.
              </p>
              <Check
                label="Enable automatic backup checks"
                checked={settings.autoBackupEnabled}
                onChange={(v) => void save({ autoBackupEnabled: v })}
              />
              <label className="block text-sm">
                Auto backup hour
                <input
                  className={inputClass}
                  type="number"
                  min={0}
                  max={23}
                  value={settings.autoBackupHour}
                  onChange={(e) =>
                    void save({ autoBackupHour: clamp(Number(e.target.value), 0, 23) })
                  }
                />
              </label>
              <p className="text-xs text-muted-foreground">
                Automatic checks need an open app and Drive authorization.
              </p>
            </Card>
          )}
          {group === "Security" && (
            <div id="security" className="scroll-mt-16">
              <Card title="Privacy & application security">
                <Check
                  label="Enable application lock"
                  checked={settings.biometricLockEnabled}
                  onChange={(v) => void save({ biometricLockEnabled: v })}
                />
                <label className="block text-sm">
                  Idle time before locking (minutes)
                  <select
                    className={inputClass}
                    value={String(settings.autoLockMinutes)}
                    onChange={(e) => void save({ autoLockMinutes: Number(e.target.value) })}
                  >
                    <option value="0">never</option>
                    <option value="1">1</option>
                    <option value="5">5</option>
                    <option value="15">15</option>
                    <option value="30">30</option>
                  </select>
                </label>
                <AppLockSettings />
                <p className="text-xs text-muted-foreground">
                  The lock protects access to the interface. It does not encrypt your financial
                  database.
                </p>
              </Card>
            </div>
          )}
          {group === "Connections" && (
            <Card title="Connected services">
              <Link className="text-primary underline" href="/email/">
                Open Integrations →
              </Link>
              <Check
                label="Check email when Panam opens"
                checked={settings.autoEmailFetchEnabled}
                onChange={(v) => void save({ autoEmailFetchEnabled: v })}
              />
              <p className="text-xs">
                Scheduled check hour: {settings.autoEmailFetchHour}:00. Gmail permission is
                required.
              </p>
              <TextArea
                label="Transaction senders (one per line)"
                value={settings.gmailSenderTerms}
                onSave={(v) => void save({ gmailSenderTerms: v })}
              />
              <TextArea
                label="Statement senders"
                value={settings.gmailStatementSenderTerms}
                onSave={(v) => void save({ gmailStatementSenderTerms: v })}
              />
              <TextArea
                label="Demat senders"
                value={settings.gmailDematSenderTerms}
                onSave={(v) => void save({ gmailDematSenderTerms: v })}
              />
              <p className="text-sm">
                Known UPI apps:{" "}
                <Link className="underline" href="/settings/upi-apps">
                  manage UPI apps
                </Link>
                .
              </p>
              <p className="text-xs">AI provider: {settings.aiProvider}.</p>
            </Card>
          )}
          {group === "Organization" && (
            <Card title="Organize your workspace">
              <SettingsLink
                href="/settings/dashboard/"
                title="Dashboard layout"
                hint="Choose and reorder Overview sections."
              />
              <SettingsLink
                href="/settings/categories/"
                title="Categories"
                hint="Organize income and expenses."
              />
              <SettingsLink
                href="/settings/merchants/"
                title="Merchants"
                hint="Review and rename merchants from your transactions."
              />
              <SettingsLink
                href="/settings/upi-apps/"
                title="UPI apps"
                hint="Manage payment apps and review spending."
              />
            </Card>
          )}
          {group === "Data & backup" && (
            <Card title="Data & backup">
              <SettingsLink
                href="/backup/"
                title="Back up or restore"
                hint="Download a copy, preview a file or find Drive backups."
              />
              <SettingsLink
                href="/health/"
                title="Data health"
                hint="Check balances and references, rebuild activity or reset local data."
              />
            </Card>
          )}
          {group === "Profile" && (
            <>
              <SettingsLink
                href="/profile/"
                title="Personal profile"
                hint="Manage the profile on this device."
              />
              {!cloudAuthEnabled && <GoogleIdentityPanel />}
            </>
          )}
        </div>
      </div>
    </section>
  );
}

function clamp(n: number, min: number, max: number) {
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.trunc(n))) : min;
}
function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="admin-section">
      <h2 className="font-semibold">{title}</h2>
      {children}
    </section>
  );
}
function Check({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <label className="flex items-center gap-2 text-sm">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  );
}
function TextArea({
  label,
  value,
  onSave,
}: {
  label: string;
  value: string;
  onSave: (v: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  return (
    <label className="block text-sm">
      {label}
      <textarea
        className={`${inputClass} mt-1`}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          if (draft !== value) onSave(draft);
        }}
      />
    </label>
  );
}

function SettingsLink({ href, title, hint }: { href: string; title: string; hint: string }) {
  return (
    <Link href={href} className="block border-b py-3 last:border-0">
      <strong className="text-sm text-primary">{title} →</strong>
      <span className="block text-xs text-muted-foreground">{hint}</span>
    </Link>
  );
}
