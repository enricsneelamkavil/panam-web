"use client";
import { PageHeader } from "../ui/finance";
import Link from "next/link";
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import type { RestoreReport } from "@/data/backup/restore";
import type { ParsedBackup } from "@/data/backup/import";
import { parseBackupJson } from "@/data/backup/restore";
import type { BackupFormat, BackupSummary } from "@/data/repositories/backup";
import { backupRepository } from "@/data/repositories/backup";
import { useAppInit } from "@/state/app-init";
import { useRepoContext } from "@/state/use-repo-context";

type PendingRestore = { raw: string; parsed: ParsedBackup; fileName: string };

export function BackupScreen() {
  const app = useAppInit();
  const ctx = useRepoContext();
  const [summary, setSummary] = useState<BackupSummary | null>(null);
  const [pending, setPending] = useState<PendingRestore | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<"idle" | "exporting" | "reading" | "restoring" | "done">(
    "idle",
  );
  const [restored, setRestored] = useState<RestoreReport | null>(null);

  useEffect(() => {
    if (!ctx) return;
    let cancelled = false;
    void backupRepository(ctx)
      .summary()
      .then((s) => {
        if (!cancelled) setSummary(s);
      })
      .catch(() => {
        if (!cancelled) setError("Summary unavailable.");
      });
    return () => {
      cancelled = true;
    };
  }, [ctx]);

  async function download(format: BackupFormat) {
    if (!ctx) return;
    setProgress("exporting");
    setError(null);
    setStatus(null);
    try {
      const json = await backupRepository(ctx).exportJson(format);
      const blob = new Blob([json], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `panam-${format}-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setStatus(
        `${format === "v2" ? "Native Panam Web V2 (default/full-fidelity)" : "Legacy iOS-compatible V1 (lossy)"} downloaded. No secrets.`,
      );
      setProgress("done");
    } catch {
      setError("Export failed; no changes were made.");
      setProgress("idle");
    }
  }

  async function selectFile(file: File | undefined) {
    setPending(null);
    setConfirmed(false);
    setRestored(null);
    setError(null);
    setStatus(null);
    if (!file) return;
    setProgress("reading");
    try {
      const raw = await file.text();
      const parsed = parseBackupJson(raw);
      if (!parsed.ok) {
        setError(`Invalid/unsupported backup rejected before writes: ${parsed.error.message}`);
        setProgress("idle");
        return;
      }
      setPending({ raw, parsed: parsed.value, fileName: file.name });
      setProgress("idle");
    } catch {
      setError("Could not read file; no changes made.");
      setProgress("idle");
    }
  }

  async function restore() {
    if (!ctx || !pending || !confirmed || app.restoring) return;
    setProgress("restoring");
    app.setRestoring(true);
    setError(null);
    setStatus("Restoring…");
    try {
      const result = await backupRepository(ctx).restore(pending.raw);
      if (!result.ok) {
        setError(`Restore failed. Your existing records are unchanged: ${result.error.message}`);
        setStatus(null);
        return;
      }
      setRestored(result.value);
      setPending(null);
      setConfirmed(false);
      setProgress("done");
      app.completeRestoration();
      setStatus(
        "Backup restored. Panam reloaded the records and skipped the first automatic payment check.",
      );
      return;
    } catch {
      setError("Restore failed. Your existing records are unchanged.");
      setStatus(null);
    } finally {
      app.setRestoring(false);
      setProgress("idle");
    }
  }

  const counts = pending ? pendingCounts(pending.parsed) : [];
  return (
    <section className="mx-auto w-full max-w-4xl min-w-0 space-y-4 break-words">
      <PageHeader title="Backup and restoration" context="Data & backup" />
      <p className="text-sm text-muted-foreground">
        Keep a copy of your finances or review a backup before replacing data on this device.
        Credentials and PDF passwords are excluded.
      </p>
      {error ? (
        <p role="alert" className="rounded border p-2 text-sm">
          {error}
        </p>
      ) : null}
      {status ? (
        <p role="status" className="text-sm">
          {status}
        </p>
      ) : null}
      {progress !== "idle" ? (
        <p className="text-xs text-muted-foreground">
          Progress: {progress}
          {app.restoring ? " / restoring" : ""}
        </p>
      ) : null}
      <div className="admin-section">
        <h2 className="font-semibold">Download a local copy</h2>
        <p className="text-sm">Financial records {summary?.totalFinancialRecords ?? "—"}.</p>
        <div className="mt-2 flex flex-wrap gap-2">
          <Button disabled={!ctx || progress === "exporting"} onClick={() => void download("v2")}>
            Download web backup (V2)
          </Button>
          <Button variant="outline" disabled={!ctx} onClick={() => void download("v1")}>
            Download mobile-compatible V1
          </Button>
        </div>
        <p className="mt-2 text-xs text-muted-foreground">
          Choose V2 for a complete web backup. V1 is for compatibility with the mobile format and
          omits web-only fields.
        </p>
        {summary ? (
          <details className="mt-2 text-xs">
            <summary>Record counts + metadata</summary>
            <pre className="overflow-auto">{JSON.stringify(summary, null, 2)}</pre>
          </details>
        ) : null}
      </div>
      <div className="admin-section">
        <h2 className="font-semibold">Restore local backup</h2>
        <p className="text-sm text-muted-foreground">
          Choose a web V2 or legacy mobile V1 JSON file. Selecting a file only opens a preview.
          Restore replaces local financial records after confirmation.
        </p>
        <input
          aria-label="Preview backup file"
          className="block max-w-full text-sm"
          type="file"
          accept=".json,application/json"
          disabled={app.restoring}
          onChange={(e) => void selectFile(e.target.files?.[0])}
        />
        {pending ? (
          <div className="mt-3 space-y-2 rounded border p-3 text-sm">
            <p>
              <strong>{pending.fileName}</strong>; format{" "}
              {pending.parsed.version === 1 ? "legacy V1" : "native V2"};{" "}
              {counts.reduce((n, c) => n + c.count, 0)} records; activity will be rebuilt.
            </p>
            <p>
              Settings applied:{" "}
              {pending.parsed.version === 1
                ? pending.parsed.data.settingsLists
                  ? "v1 four lists only"
                  : "none"
                : "full V2 settings replaced"}
              . Legacy backups leave other preferences unchanged.
            </p>
            <details>
              <summary>Available record counts</summary>
              <pre className="overflow-auto">
                {JSON.stringify(
                  Object.fromEntries(counts.map((c) => [c.name, c.count] as const)),
                  null,
                  2,
                )}
              </pre>
            </details>
            {pending.parsed.version === 1 ? (
              <V1Warnings parsed={pending.parsed} />
            ) : (
              <p className="text-xs">Web backup validated. Field and reference checks passed.</p>
            )}
            <p className="font-medium text-destructive">
              Restoring replaces your financial records. This cannot be undone.
            </p>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" onClick={() => void download("v2")}>
                Export current V2 first
              </Button>
              <Button
                variant="outline"
                onClick={() => {
                  setPending(null);
                  setConfirmed(false);
                }}
              >
                Cancel
              </Button>
            </div>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={confirmed}
                onChange={(e) => setConfirmed(e.target.checked)}
              />
              I confirm replacement and have exported current data if needed.
            </label>
            <Button
              variant="destructive"
              disabled={!confirmed || app.restoring}
              onClick={() => void restore()}
            >
              Restore + replace
            </Button>
          </div>
        ) : null}
      </div>
      {restored ? (
        <div className="admin-section text-sm">
          <h2 className="font-semibold">Restoration report</h2>
          <p>
            Version {restored.version}; events rebuilt {restored.eventsRebuilt}; settings `
            {restored.settingsApplied}`; integrity ok={String(restored.integrity.ok)}.
          </p>
          <p>Counts {JSON.stringify(restored.counts)}</p>
          <Diagnostics restored={restored} />
        </div>
      ) : null}
      <p className="text-xs">
        <Link className="underline" href="/health">
          Open data health →
        </Link>
      </p>
    </section>
  );
}

function pendingCounts(parsed: ParsedBackup) {
  const source =
    parsed.version === 1
      ? countsV1(parsed)
      : Object.fromEntries(
          Object.entries(parsed.data.entities).map(([k, v]) => [k, v.length] as const),
        );
  return Object.entries(source).map(([name, count]) => ({ name, count }));
}
function countsV1(parsed: Extract<ParsedBackup, { version: 1 }>) {
  return Object.fromEntries(
    Object.entries(parsed.data.entities).map(([k, v]) => [k, v.length] as const),
  );
}
function V1Warnings({ parsed }: { parsed: Extract<ParsedBackup, { version: 1 }> }) {
  const r = parsed.data.report;
  return (
    <div className="space-y-2 text-sm">
      <p>
        Legacy import: {r.unsupportedKeys.length} unsupported fields, {r.defaulted.length} defaults
        and {r.dangling.length} missing links.
      </p>
      <details className="text-xs">
        <summary>Review compatibility details</summary>
        <pre className="mt-2 break-all whitespace-pre-wrap">
          {JSON.stringify(
            {
              unsupportedFields: r.unsupportedKeys,
              defaults: r.defaulted,
              missingLinks: r.dangling,
            },
            null,
            2,
          )}
        </pre>
      </details>
    </div>
  );
}
function Diagnostics({ restored }: { restored: RestoreReport }) {
  return (
    <details className="mt-2">
      <summary>Import diagnostics + unresolved references</summary>
      <pre className="overflow-auto text-xs">
        {JSON.stringify(
          {
            parse: restored.parse,
            orphans: restored.integrity.orphans,
            duplicateIds: restored.integrity.duplicateIds,
            amountProblems: restored.integrity.amountProblems,
            eventsDrift: restored.integrity.eventsDrift,
            balanceDiffs: restored.integrity.balanceDiffs,
            noRepairOrphans: true,
            noRollback: true,
          },
          null,
          2,
        )}
      </pre>
    </details>
  );
}
