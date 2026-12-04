"use client";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { backupRepository } from "@/data/repositories/backup";
import { jobRunsRepository } from "@/data/repositories/job-runs";
import { parseBackupJson } from "@/data/backup/restore";
import type { ParsedBackup } from "@/data/backup/import";
import {
  discoverMobileDriveBackups,
  downloadDriveBackup,
  listDriveBackups,
  uploadDriveBackup,
  type DriveBackupFile,
} from "@/integrations/google-api";
import { GoogleConnectionPanel } from "./google-connection-panel";
import { useAppInit } from "@/state/app-init";
import { useRepoContext } from "@/state/use-repo-context";

export function DriveBackupPanel() {
  const app = useAppInit();
  const ctx = useRepoContext();
  const [files, setFiles] = useState<DriveBackupFile[]>([]);
  const [mobile, setMobile] = useState<DriveBackupFile[]>([]);
  const [selected, setSelected] = useState<DriveBackupFile | null>(null);
  const [pending, setPending] = useState<{
    raw: string;
    parsed: ParsedBackup;
    name: string;
  } | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [last, setLast] = useState<string | null>(null);
  useEffect(() => {
    if (!ctx) return;
    let active = true;
    jobRunsRepository(ctx)
      .get("autoBackup")
      .then((job) => {
        if (active) setLast(job?.lastRunAt?.toString() ?? null);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [ctx]);
  async function refresh() {
    if (!ctx) return;
    setError(null);
    try {
      setFiles(await listDriveBackups(ctx));
      setMobile(await discoverMobileDriveBackups(ctx));
      setLast((await jobRunsRepository(ctx).get("autoBackup"))?.lastRunAt?.toString() ?? null);
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Drive discovery failed; local backups still work.",
      );
    }
  }
  async function upload(format: "v1" | "v2") {
    if (!ctx) return;
    setError(null);
    try {
      const json = await backupRepository(ctx).exportJson(format);
      const file = await uploadDriveBackup(ctx, json, format);
      setStatus(`Uploaded separate web ` + file.name);
      await refresh();
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : "Drive upload failed; no silent success; no mobile overwrite.",
      );
    }
  }
  async function choose(file: DriveBackupFile | null) {
    if (!ctx || !file) return;
    setSelected(file);
    setPending(null);
    setConfirmed(false);
    try {
      const raw = await downloadDriveBackup(ctx, file.id);
      const parsed = parseBackupJson(raw);
      if (!parsed.ok) {
        setError(`Validation rejected before writes: ${parsed.error.message}`);
        return;
      }
      setPending({ raw, parsed: parsed.value, name: file.name });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Download/validation failed; no writes.");
    }
  }
  async function restore() {
    if (!ctx || !pending || !confirmed || app.restoring) return;
    app.setRestoring(true);
    try {
      const result = await backupRepository(ctx).restore(pending.raw);
      if (!result.ok) {
        setError(`Restore failed; no silent partial; no rollback: ${result.error.message}`);
        app.setRestoring(false);
        return;
      }
      setStatus(
        "Restored from Drive + events rebuilt + diagnostics; app reloading; no auto autopay.",
      );
      app.completeRestoration();
    } catch {
      app.setRestoring(false);
      setError("Restore failed; no silent partial; no rollback.");
    }
  }
  return (
    <section id="drive" className="mx-auto mt-6 max-w-4xl scroll-mt-16 space-y-3">
      <GoogleConnectionPanel />
      <div className="admin-section text-sm">
        <h2 className="font-semibold">Drive backups</h2>
        <p className="text-xs">
          Web uploads use separate filenames and do not replace the original mobile backup. Last
          recorded automatic backup run:{" "}
          {last ? new Date(Number(last)).toLocaleString("en-IN") : "not recorded"}.
        </p>
        <div className="mt-2 flex flex-wrap gap-2">
          <Button size="sm" disabled={!ctx} onClick={() => void refresh()}>
            Discover backups
          </Button>
          <Button size="sm" disabled={!ctx} onClick={() => void upload("v2")}>
            Manual V2 upload
          </Button>
          <Button size="sm" variant="outline" disabled={!ctx} onClick={() => void upload("v1")}>
            Manual V1 upload
          </Button>
        </div>
        {status ? <p role="status">{status}</p> : null}
        {error ? <p role="alert">{error}</p> : null}
        <ul className="mt-2 space-y-1">
          {files.map((f) => (
            <li key={f.id}>
              <button className="underline" onClick={() => void choose(f)}>
                {f.name}
              </button>{" "}
              {f.modifiedTime ?? ""}
            </li>
          ))}
        </ul>
        <details>
          <summary>Find a legacy mobile backup (panam_backup.json)</summary>
          <p>
            Only backups visible to this Google authorization appear here. The original file is not
            modified.
          </p>
          <ul>
            {mobile.map((f) => (
              <li key={f.id}>
                {f.name} {f.modifiedTime ?? ""}{" "}
                <button className="underline" onClick={() => void choose(f)}>
                  read-only restore preview
                </button>
              </li>
            ))}
          </ul>
        </details>
        {pending ? (
          <div className="rounded border p-2">
            <p>
              Validated {pending.name}; version {pending.parsed.version === 1 ? "V1" : "V2"};
              restoring replaces local records. It cannot be undone. The original file stays in
              Drive.
            </p>
            <label className="flex gap-2">
              <input
                type="checkbox"
                checked={confirmed}
                onChange={(e) => setConfirmed(e.target.checked)}
              />
              Confirm replacing all local financial data.{" "}
              <span>Current selected {selected?.name ?? ""}</span>
            </label>
            <Button
              variant="destructive"
              disabled={!confirmed || app.restoring}
              onClick={() => void restore()}
            >
              Restore from Drive + replace
            </Button>
          </div>
        ) : null}
      </div>
    </section>
  );
}
