"use client";
import { PageHeader } from "../ui/finance";
import Link from "next/link";
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import type { BackupSummary } from "@/data/repositories/backup";
import { backupRepository } from "@/data/repositories/backup";
import type { IntegrityReport } from "@/data/repositories/integrity";
import { runUnitOfWork } from "@/data/repositories/unit-of-work";
import { useAppInit } from "@/state/app-init";
import { useRepoContext } from "@/state/use-repo-context";

export function HealthScreen() {
  const app = useAppInit();
  const ctx = useRepoContext();
  const [summary, setSummary] = useState<BackupSummary | null>(null);
  const [report, setReport] = useState<IntegrityReport | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmedReset, setConfirmedReset] = useState(false);
  const [busy, setBusy] = useState(false);

  async function refresh() {
    if (!ctx) return;
    setBusy(true);
    setError(null);
    try {
      const repo = backupRepository(ctx);
      const [s, r] = await Promise.all([repo.summary(), repo.integrity()]);
      setSummary(s);
      setReport(r);
    } catch {
      setError("Data health could not be loaded.");
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    let cancelled = false;
    async function run() {
      if (!ctx) return;
      try {
        const repo = backupRepository(ctx);
        const [s, r] = await Promise.all([repo.summary(), repo.integrity()]);
        if (cancelled) return;
        setSummary(s);
        setReport(r);
      } catch {
        if (!cancelled) setError("Data health could not be loaded.");
      }
    }
    void run();
    return () => {
      cancelled = true;
    };
  }, [ctx]);

  async function rebuild() {
    if (!ctx) return;
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      const rebuilt = await runUnitOfWork(ctx, (uow) => uow.rebuildEvents());
      setStatus(`Derived events rebuilt: ${rebuilt}. Source entities unchanged.`);
      app.reload();
      await refresh();
    } catch {
      setError("Could not rebuild activity. No changes were committed.");
    } finally {
      setBusy(false);
    }
  }
  async function reset() {
    if (!ctx || !confirmedReset || app.restoring) return;
    setBusy(true);
    setError(null);
    setStatus(null);
    app.setRestoring(true);
    try {
      const result = await backupRepository(ctx).reset();
      if (!result.ok) {
        setError(`Could not reset local data: ${result.error.message}`);
        app.setRestoring(false);
        return;
      }
      setConfirmedReset(false);
      setStatus(
        "Database deleted; app reopening empty local DB. No partial financial records retained.",
      );
      app.completeRestoration();
    } catch {
      app.setRestoring(false);
      setError("Could not reset local data.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="mx-auto w-full max-w-4xl space-y-4">
      <PageHeader title="Data health" context="Local records" />
      <p className="text-sm text-muted-foreground">
        Check the records on this device for missing links, unexpected amounts and balance
        differences. Checks do not change your data.
      </p>
      {error ? <p role="alert">{error}</p> : null}
      {status ? <p role="status">{status}</p> : null}
      {busy ? <p className="text-xs">Working…</p> : null}
      <Button variant="outline" disabled={!ctx || busy} onClick={() => void refresh()}>
        Run checks again
      </Button>
      <div className="admin-section">
        <h2 className="font-semibold">Record inventory</h2>
        <p className="text-sm">
          Financial records {summary?.totalFinancialRecords ?? "—"}; secrets excluded.
        </p>
        <details>
          <summary>Counts by record type</summary>
          <pre className="overflow-auto text-xs">
            {JSON.stringify(summary?.counts ?? {}, null, 2)}
          </pre>
        </details>
        <p className="text-sm">
          <Link className="underline" href="/backup">
            Open backup and restoration
          </Link>
        </p>
      </div>
      <div className="admin-section">
        <h2 className="font-semibold">Integrity diagnostics (read-only)</h2>
        {report ? (
          <>
            <p className="text-sm">
              {report.ok ? "Checks passed" : "Needs review"} · missing links {report.orphans.length}
              ; duplicate ids {report.duplicateIds.length}; amount problems{" "}
              {report.amountProblems.length}; activity differences{" "}
              {report.eventsDrift.missing.length + report.eventsDrift.extra.length}; balance
              differences {report.balanceDiffs.length}.
            </p>
            <details className="text-xs">
              <summary>Full report</summary>
              <pre className="overflow-auto">{JSON.stringify(report, null, 2)}</pre>
            </details>
            <p className="text-xs">
              Manual opening balances can cause differences. Review the details before taking
              action.
            </p>
          </>
        ) : (
          <p>No report yet.</p>
        )}
      </div>
      <div className="admin-section">
        <h2 className="font-semibold">Maintenance tools</h2>
        <p className="text-sm text-muted-foreground">
          Preview compares balances without writing. Rebuilding regenerates activity from your
          financial records.
        </p>
        <Button variant="outline" disabled={!ctx || busy} onClick={() => void refresh()}>
          Recalculate balances preview
        </Button>
        <Button
          variant="outline"
          className="ml-2"
          disabled={!ctx || busy}
          onClick={() => void rebuild()}
        >
          Rebuild derived events
        </Button>
      </div>
      <details className="report-fold border-destructive/40">
        <summary>Delete local data</summary>
        <div className="mt-4 space-y-3">
          <p className="text-sm text-muted-foreground">
            This permanently deletes the database on this device.{" "}
            <Link className="underline" href="/backup">
              Export current data first
            </Link>
            .
          </p>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={confirmedReset}
              onChange={(e) => setConfirmedReset(e.target.checked)}
            />
            I confirm delete entire local database.
          </label>
          <Button
            variant="destructive"
            disabled={!ctx || !confirmedReset || busy || app.restoring}
            onClick={() => void reset()}
          >
            Delete database
          </Button>
        </div>
      </details>
    </section>
  );
}
