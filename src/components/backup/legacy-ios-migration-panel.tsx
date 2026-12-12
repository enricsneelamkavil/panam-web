"use client";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { GoogleConnectionPanel, GOOGLE_DRIVE_SCOPE } from "@/components/google/google-connection-panel";
import {
  discoverMobileDriveBackups,
  downloadDriveBackup,
  type DriveBackupFile,
} from "@/integrations/google-api";
import { getValidGoogleToken, GoogleConnectionError } from "@/integrations/google";
import { parseBackupJson } from "@/data/backup/restore";
import type { ParsedBackup } from "@/data/backup/import";
import { backupRepository } from "@/data/repositories/backup";
import { useAppInit } from "@/state/app-init";
import { useRepoContext } from "@/state/use-repo-context";

/**
 * Minimal, read-only legacy iOS migration entry on the Backup screen.
 *
 * Discovers `panam_backup.json` (the legacy iOS backup name) in the owner's
 * Google Drive appDataFolder, downloads it for validation, and offers an
 * explicitly-confirmed restore. Never uploads to, modifies or deletes Drive
 * files. Rendered inside /backup, so it inherits the AppLockReadinessGate
 * (strict AL1 readiness + authentication) and the cloud-copy restore guard in
 * `backupRepository.restore`.
 */
type PendingRestore = { raw: string; parsed: ParsedBackup; name: string };

export function LegacyIosMigrationPanel() {
  const app = useAppInit();
  const ctx = useRepoContext();
  const [files, setFiles] = useState<DriveBackupFile[]>([]);
  const [connected, setConnected] = useState<boolean | null>(null);
  const [pending, setPending] = useState<PendingRestore | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!ctx) return;
    let active = true;
    getValidGoogleToken(ctx)
      .then(() => {
        if (active) setConnected(true);
      })
      .catch((e) => {
        if (active)
          setConnected(
            e instanceof GoogleConnectionError && e.kind !== "not-connected" ? null : false,
          );
      });
    return () => {
      active = false;
    };
  }, [ctx]);

  async function discover() {
    if (!ctx) return;
    setError(null);
    setStatus(null);
    setFiles([]);
    try {
      // Require an authorized Google connection before touching Drive.
      await getValidGoogleToken(ctx);
      const found = await discoverMobileDriveBackups(ctx);
      setFiles(found);
      if (found.length === 0) {
        setStatus(
          'No legacy iOS backup ("panam_backup.json") found in this Drive app folder.',
        );
      }
    } catch (e) {
      if (e instanceof GoogleConnectionError) {
        setError(
          `Google Drive authorization required: ${e.message}. Connect Drive above, then retry discovery. No Drive files are touched.`,
        );
      } else {
        setError(
          e instanceof Error ? e.message : "Legacy discovery failed; no changes made.",
        );
      }
    }
  }

  async function choose(file: DriveBackupFile) {
    if (!ctx) return;
    setPending(null);
    setConfirmed(false);
    setError(null);
    setStatus(null);
    try {
      const raw = await downloadDriveBackup(ctx, file.id);
      const parsed = parseBackupJson(raw);
      if (!parsed.ok) {
        setError(`Legacy backup rejected before any writes: ${parsed.error.message}`);
        return;
      }
      setPending({ raw, parsed: parsed.value, name: file.name });
      setStatus(`Validated legacy iOS backup "${file.name}". Confirm to restore.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Download/validation failed; no writes.");
    }
  }

  async function restore() {
    if (!ctx || !pending || !confirmed || app.restoring) return;
    setStatus("Restoring…");
    app.setRestoring(true);
    try {
      const result = await backupRepository(ctx).restore(pending.raw);
      if (!result.ok) {
        setError(`Restore failed. Your existing records are unchanged: ${result.error.message}`);
        setStatus(null);
        return;
      }
      setPending(null);
      setConfirmed(false);
      setStatus("Legacy iOS backup restored. Panam reloaded the records.");
      app.completeRestoration();
    } catch {
      setError("Restore failed. Your existing records are unchanged.");
    } finally {
      app.setRestoring(false);
    }
  }

  const counts = pending ? pendingCounts(pending.parsed) : [];

  const buttonLabel =
    connected === null
      ? "Checking Drive connection…"
      : connected === false
        ? "Connect Google Drive first"
        : "Discover legacy iOS backup";

  return (
    <section id="legacy-ios-migration" className="mt-8 space-y-3">
      <Card>
        <CardHeader>
          <CardTitle>Import from legacy iOS app</CardTitle>
          <CardDescription>
            Discover and restore a legacy iOS backup (&quot;panam_backup.json&quot;) previously stored in
            this Google Drive app folder. Discovery and download are read-only; Panam never
            modifies or deletes files on Drive. Restoring replaces local financial records after
            explicit confirmation and cannot be undone. Credentials and PDF passwords are never
            part of the backup.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <GoogleConnectionPanel scope={GOOGLE_DRIVE_SCOPE} />
          <div className="flex flex-wrap gap-2">
            <Button
              disabled={!ctx || connected !== true || app.restoring}
              onClick={() => void discover()}
            >
              {buttonLabel}
            </Button>
          </div>
          {status ? <p role="status" className="text-xs">{status}</p> : null}
          {error ? (
            <p role="alert" className="text-xs rounded border p-2">
              {error}
            </p>
          ) : null}
          {files.length > 0 ? (
            <div>
              <p className="text-xs text-muted-foreground">
                Found legacy iOS backup(s) in Drive. Select one to preview and restore.
              </p>
              <ul className="space-y-1 text-xs">
                {files.map((f) => (
                  <li key={f.id}>
                    <button
                      className="underline text-sm text-primary"
                      onClick={() => void choose(f)}
                      disabled={app.restoring}
                    >
                      {f.name}
                    </button>{" "}
                    <span className="text-muted-foreground">{f.modifiedTime ?? ""}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {pending ? (
            <div className="mt-3 space-y-2 rounded border p-3 text-sm">
              <p>
                <strong>{pending.name}</strong>; legacy iOS backup validated;{" "}
                {counts.reduce((n, c) => n + c.count, 0)} records; activity will be rebuilt.
              </p>
              <p className="font-medium text-destructive">
                Restoring replaces your financial records. This cannot be undone.
              </p>
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="outline"
                  disabled={app.restoring}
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
              <CardFooter>
                <Button
                  variant="destructive"
                  disabled={!confirmed || app.restoring}
                  onClick={() => void restore()}
                >
                  Restore legacy iOS backup
                </Button>
              </CardFooter>
            </div>
          ) : null}
        </CardContent>
      </Card>
    </section>
  );
}

function pendingCounts(parsed: ParsedBackup) {
  const source = Object.fromEntries(
    Object.entries(parsed.data.entities).map(([k, v]) => [k, v.length] as const),
  );
  return Object.entries(source).map(([name, count]) => ({ name, count }));
}
