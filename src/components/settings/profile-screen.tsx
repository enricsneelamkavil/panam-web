"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { Suspense, useEffect, useMemo, useState } from "react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

import { CloudIdentityPanel } from "@/components/google/cloud-identity-panel";
import { GoogleIdentityPanel } from "@/components/google/google-identity-panel";
import { CloudSyncStatus } from "@/components/layout/cloud-sync-status";
import { ProfileAvatar } from "@/components/profile/profile-avatar";
import {
  elapsedDaysInPeriod,
  monthlySpending,
  profilePeriod,
  profilePeriodLabel,
  profilePeriodStats,
  type ProfilePeriodMode,
} from "@/components/profile/profile-stats";
import { useProfileIdentity } from "@/components/profile/use-profile-identity";
import { Button } from "@/components/ui/button";
import { DataState, PageHeader } from "@/components/ui/finance";
import { useDisplayAmount } from "@/components/ui/use-display-amount";
import { categoriesRepository } from "@/data/repositories/categories";
import { transactionsRepository } from "@/data/repositories/transactions";
import { addDays, toLocalDate } from "@/domain/dates";
import type { Category, Transaction } from "@/domain/models/entities";
import { hostedIntegrationsDisabled } from "@/lib/hosted-integrations";
import { cloudAuthEnabled } from "@/lib/cloud-session";
import { useAppInit } from "@/state/app-init";
import { useRepoContext } from "@/state/use-repo-context";

const compactRupees = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  notation: "compact",
  maximumFractionDigits: 1,
});
const axisTick = { fontSize: 11, fill: "var(--muted-foreground)" };

const PROFILE_HREF = "/profile/";
const ACCOUNT_CONNECTION_HREF = `${PROFILE_HREF}#account-connection`;

function LinkCard({
  title,
  hint,
  href,
  status,
}: {
  title: string;
  hint: string;
  href: string;
  status?: string | undefined;
}) {
  return (
    <Link
      href={href}
      className="flex min-h-24 flex-col justify-between gap-3 rounded-lg border bg-card p-4 transition-colors hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
    >
      <span className="min-w-0">
        <strong className="block truncate text-sm font-medium">{title}</strong>
        <span className="mt-1 block text-xs text-muted-foreground">{hint}</span>
      </span>
      {status ? <span className="text-xs font-medium text-muted-foreground">{status}</span> : null}
    </Link>
  );
}

function SectionHeading({ id, title, hint }: { id: string; title: string; hint?: string }) {
  return (
    <div className="mb-3">
      <h2 id={id} className="text-lg font-semibold tracking-tight">
        {title}
      </h2>
      {hint ? <p className="mt-1 text-sm text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

export function ProfileScreen() {
  const app = useAppInit();
  const ctx = useRepoContext();
  const router = useRouter();
  const identity = useProfileIdentity();
  const formatAmount = useDisplayAmount();
  const amountsHidden = app.settings?.amountsHidden ?? false;

  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [today, setToday] = useState("");
  const [periodMode, setPeriodMode] = useState<ProfilePeriodMode>("calendar");

  useEffect(() => {
    if (!ctx) return;
    let cancelled = false;
    async function run() {
      const [savedTransactions, savedCategories] = await Promise.all([
        transactionsRepository(ctx!).list(),
        categoriesRepository(ctx!).list(),
      ]);
      if (cancelled) return;
      setTransactions(savedTransactions);
      setCategories(savedCategories);
      setToday(toLocalDate(ctx!.now()));
      setStatus("ready");
    }
    void run().catch(() => {
      if (!cancelled) setStatus("error");
    });
    return () => {
      cancelled = true;
    };
  }, [ctx]);

  const safeToday = today || "1970-01-01";
  const period = useMemo(() => profilePeriod(periodMode, safeToday), [periodMode, safeToday]);

  const stats = useMemo(
    () => profilePeriodStats(transactions, period, safeToday),
    [transactions, period, safeToday],
  );
  const monthly = useMemo(() => monthlySpending(transactions, period), [transactions, period]);

  const categoryNames = useMemo(() => new Map(categories.map((c) => [c.id, c.name])), [categories]);
  const topCategoryName = (() => {
    if (!stats.topCategory) return null;
    const id = stats.topCategory.categoryId;
    if (id === null) return "Uncategorized";
    return categoryNames.get(id) ?? "Unavailable category";
  })();

  const periodStart = period.start;
  const periodEndInclusive = addDays(period.endExclusive, -1);
  const periodComplete = safeToday >= period.endExclusive;
  const periodInProgress =
    safeToday >= period.start && safeToday < period.endExclusive && !periodComplete;
  const elapsedDays = elapsedDaysInPeriod(period, safeToday);

  const heading = identity.displayName
    ? identity.displayName
    : identity.isGuest
      ? "Guest account"
      : "Local profile";

  if (status === "loading" || app.status === "loading") {
    return (
      <section className="w-full space-y-4">
        <PageHeader title="Profile" context="Personal financial dashboard" />
        <DataState message="Loading your profile…" />
      </section>
    );
  }
  if (status === "error" || app.status === "error") {
    return (
      <section className="w-full space-y-4">
        <PageHeader title="Profile" context="Personal financial dashboard" />
        <DataState error message="Profile could not be loaded." />
      </section>
    );
  }

  return (
    <section className="w-full space-y-8" aria-label="Profile">
      <PageHeader title="Profile" context="Personal financial dashboard" />

      {/* A — identity */}
      <section aria-labelledby="profile-identity-heading" className="space-y-3">
        <SectionHeading id="profile-identity-heading" title="Profile identity" />
        <div className="flex flex-col gap-4 rounded-xl border bg-card p-4 sm:flex-row sm:items-center sm:p-6">
          <ProfileAvatar
            name={identity.displayName}
            email={identity.email}
            imageUrl={identity.picture}
            className="size-12"
            size={48}
          />
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-xl font-semibold tracking-tight">{heading}</h2>
            {identity.email ? (
              <p className="mt-1 truncate text-sm text-muted-foreground">{identity.email}</p>
            ) : null}
            <p className="mt-1 text-sm text-muted-foreground">{identity.accountType}</p>
          </div>
          <div className="flex flex-col items-start gap-2 sm:items-end">
            {identity.isGuest ? (
              <span className="rounded-md border px-2 py-1 text-xs font-medium">Guest</span>
            ) : null}
            <CloudSyncStatus />
          </div>
        </div>
      </section>

      {/* B — annual spending (primary visual) */}
      <section aria-labelledby="annual-spending-heading" className="space-y-3">
        <SectionHeading id="annual-spending-heading" title="Annual spending" />
        <div className="rounded-xl border bg-card p-4 md:p-6">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-xs font-medium text-muted-foreground">
                {periodMode === "calendar" ? "Calendar year" : "Indian financial year"}
              </p>
              <h2 className="mt-1 text-xl font-semibold tracking-tight">
                {profilePeriodLabel(periodMode, period)}
              </h2>
              <p className="mt-1 text-xs text-muted-foreground">
                {periodStart} – {periodEndInclusive}
                {periodInProgress ? " · year-to-date" : periodComplete ? "" : ""}
              </p>
            </div>
            <div
              role="group"
              aria-label="Reporting period"
              className="flex rounded-md border bg-background p-1"
            >
              <button
                type="button"
                aria-pressed={periodMode === "calendar"}
                onClick={() => setPeriodMode("calendar")}
                className={`rounded px-3 py-1.5 text-xs font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none ${
                  periodMode === "calendar"
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                Calendar year
              </button>
              <button
                type="button"
                aria-pressed={periodMode === "financial"}
                onClick={() => setPeriodMode("financial")}
                className={`rounded px-3 py-1.5 text-xs font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none ${
                  periodMode === "financial"
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                Financial year
              </button>
            </div>
          </div>

          <p className="money mt-5 text-3xl font-semibold tracking-tight md:text-4xl">
            {formatAmount(stats.totalSpendingMinor)}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            Total spending · {periodMode === "calendar" ? "calendar year" : "financial year"}
            {periodInProgress ? " · year-to-date" : ""}
          </p>

          <div className="mt-5">
            <h3 className="mb-2 text-sm font-medium">Monthly spending</h3>
            {stats.totalSpendingMinor === 0 && transactions.length === 0 ? (
              <DataState message="No recorded transactions in this period." />
            ) : monthly.every((point) => point.amountMinor === 0) ? (
              <DataState message="No recorded spending in this period." />
            ) : (
              <div className="h-56 min-w-0">
                <ResponsiveContainer width="100%" height="100%" minWidth={0}>
                  <BarChart data={monthly} margin={{ top: 4, right: 8, bottom: 0, left: 8 }}>
                    <CartesianGrid stroke="var(--border)" vertical={false} />
                    <XAxis
                      dataKey="label"
                      height={24}
                      tick={axisTick}
                      axisLine={false}
                      tickLine={false}
                    />
                    <YAxis
                      width={60}
                      tick={axisTick}
                      tickFormatter={(value: number) =>
                        amountsHidden ? "••••" : compactRupees.format(value / 100)
                      }
                    />
                    <Tooltip
                      contentStyle={{ background: "var(--card)", borderColor: "var(--border)" }}
                      formatter={(v) => (amountsHidden ? "••••" : formatAmount(Number(v)))}
                    />
                    <Bar
                      isAnimationActive={false}
                      name="Spending"
                      fill="var(--chart-1)"
                      dataKey="amountMinor"
                    />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* C — personal financial statistics */}
      <section aria-labelledby="personal-statistics-heading" className="space-y-3">
        <SectionHeading id="personal-statistics-heading" title="Personal financial statistics" />
        <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-lg border bg-card p-4">
            <dt className="text-xs font-medium text-muted-foreground">Transactions recorded</dt>
            <dd className="money mt-1 text-lg font-medium">{stats.transactionCount}</dd>
          </div>
          <div className="rounded-lg border bg-card p-4">
            <dt className="text-xs font-medium text-muted-foreground">Spending transactions</dt>
            <dd className="money mt-1 text-lg font-medium">{stats.spendingTransactionCount}</dd>
          </div>
          <div className="rounded-lg border bg-card p-4">
            <dt className="text-xs font-medium text-muted-foreground">
              Days with recorded transactions
            </dt>
            <dd className="money mt-1 text-lg font-medium">{stats.distinctTransactionDays}</dd>
          </div>
          <div className="rounded-lg border bg-card p-4">
            <dt className="text-xs font-medium text-muted-foreground">Top spending category</dt>
            <dd className="mt-1 truncate text-lg font-medium" title={topCategoryName ?? undefined}>
              {topCategoryName ?? "No spending"}
            </dd>
          </div>
          <div className="rounded-lg border bg-card p-4 sm:col-span-2 lg:col-span-2">
            <dt className="text-xs font-medium text-muted-foreground">Average daily spending</dt>
            <dd className="money mt-1 text-lg font-medium">
              {formatAmount(stats.averageDailySpendingMinor)}
            </dd>
            <p className="mt-1 text-xs text-muted-foreground">
              Divided by {elapsedDays} elapsed calendar {elapsedDays === 1 ? "day" : "days"}
              {periodInProgress ? " so far" : ""}; not future days.
            </p>
          </div>
        </dl>
      </section>

      {/* D — connections and integrations */}
      <section id="connections" aria-labelledby="connections-heading" className="space-y-3">
        <SectionHeading
          id="connections-heading"
          title="Connections and integrations"
          hint={
            hostedIntegrationsDisabled
              ? "Hosted integrations are disabled in this build."
              : "Existing permissions and services only. Google sign-in does not itself grant Gmail, Drive, or other access."
          }
        />
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {!hostedIntegrationsDisabled && (
            <LinkCard
              title="Google account"
              hint="Profile identity and account connection; separate from service permissions."
              href={ACCOUNT_CONNECTION_HREF}
              status={
                cloudAuthEnabled
                  ? identity.cloudSessionPresent
                    ? identity.accountType
                    : undefined
                  : identity.googleProfileConnected
                    ? "Google profile connected on this device"
                    : undefined
              }
            />
          )}
          <LinkCard
            title={hostedIntegrationsDisabled ? "Financial Imports" : "Gmail / Financial Imports"}
            hint={
              hostedIntegrationsDisabled
                ? "Review local financial imports."
                : cloudAuthEnabled
                  ? "Review imports or connect Gmail separately; Gmail consent is not implied by sign-in."
                  : "Gmail and local imports; separate permissions are required."
            }
            href="/email/"
          />
          {!hostedIntegrationsDisabled && !cloudAuthEnabled ? (
            <LinkCard
              title="Google Drive backups"
              hint="Private backup discovery, export or restore where supported."
              href="/backup/#drive"
            />
          ) : null}
          {!hostedIntegrationsDisabled && !cloudAuthEnabled ? (
            <LinkCard
              title="Upstox"
              hint="Existing read-only holdings connection; no live fetch from this page."
              href="/email/"
            />
          ) : null}
          <LinkCard
            title="Connections"
            hint="Review available integration permissions and settings."
            href="/settings/#connections"
          />
        </div>

        <div id="account-connection" className="mt-4 scroll-mt-16">
          {cloudAuthEnabled ? (
            <Suspense fallback={null}>
              <CloudIdentityPanel />
            </Suspense>
          ) : (
            <GoogleIdentityPanel />
          )}
        </div>
      </section>

      {/* E — data and preferences */}
      <section
        id="data-preferences"
        aria-labelledby="data-preferences-heading"
        className="space-y-3"
      >
        <SectionHeading
          id="data-preferences-heading"
          title="Data and preferences"
          hint="Backup remains available; cloud sync status above reflects actual reported state only."
        />
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <LinkCard
            title="Cloud sync & workspace"
            hint="Review workspace, synchronization and cloud-migration options on Backup."
            href="/backup/"
          />
          <LinkCard
            title="Backup & restore"
            hint="Download, preview, restore or find backups. Nothing here says backups are unnecessary."
            href="/backup/"
          />
          <LinkCard
            title="Privacy & security"
            hint="Application lock and security settings."
            href="/settings/#security"
          />
          <LinkCard
            title="App preferences"
            hint="Theme, privacy, periods and app settings."
            href="/settings/"
          />
          {identity.cloudGuest ? (
            <LinkCard
              title="Guest recovery"
              hint="Create a recovery code or connect Google without losing guest data."
              href={ACCOUNT_CONNECTION_HREF}
            />
          ) : null}
        </div>

        {app.settings ? (
          <div className="rounded-lg border bg-card p-4 text-sm">
            <h3 className="font-medium">Local preferences</h3>
            <p className="mt-1">
              {app.settings.currency} · {app.settings.timezone}
            </p>
            <p className="mt-1 text-muted-foreground">
              Last updated {new Date(app.settings.updatedAt).toLocaleString("en-IN")}
            </p>
          </div>
        ) : null}

        {!cloudAuthEnabled ? (
          <div className="flex flex-wrap gap-2">
            <Button asChild variant="outline" size="sm">
              <Link href="/backup/">Backup &amp; data</Link>
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void app.logout().then(() => router.replace("/login/"))}
            >
              Return to sign-in
            </Button>
          </div>
        ) : null}
      </section>

      {/* F — Year in Review is intentionally deferred; no snapshot, scheduling or dead CTA. */}
    </section>
  );
}
