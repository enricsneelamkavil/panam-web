"use client";

import { useCallback, useEffect, useState } from "react";
import { z } from "zod";

import { Button } from "@/components/ui/button";
import { DeleteButton } from "@/components/ui/icon-action-button";
import { controlClass } from "@/components/ui/finance";
import type { FinancialImportsClient } from "./financial-imports";

const storageSchema = z.object({
  statementSourceBytes: z.number(),
  investmentSourceBytes: z.number(),
  stagedAttachmentBytes: z.number(),
  stagedEmailBodyBytes: z.number(),
  totalBytes: z.number(),
  note: z.string().optional(),
});
const cleanupSchema = z
  .object({
    dryRun: z.boolean(),
    removed: z
      .object({
        proofs: z.number(),
        statements: z.number(),
        investments: z.number(),
        attachments: z.number(),
      })
      .optional(),
  })
  .passthrough();
const bulkSchema = z.object({
  results: z.array(z.object({ id: z.string(), ok: z.boolean(), error: z.string().optional() })),
  deleted: z.number(),
  failed: z.number(),
});

const quotaCategory = z.object({
  current: z.number(),
  soft: z.number(),
  hard: z.number(),
  remaining: z.number(),
  softExceeded: z.boolean(),
  hardExceeded: z.boolean().optional(),
  ok: z.boolean().optional(),
  atHard: z.boolean().optional(),
});
const quotaSchema = z
  .object({
    sourceDocument: quotaCategory,
    artwork: quotaCategory,
    temporary: quotaCategory,
    individualPdfBytes: z.number(),
    individualArtworkBytes: z.number(),
    note: z.string().optional(),
  })
  .passthrough();
const fmtBytes = (n: number) => `${n.toLocaleString("en-IN")} bytes`;

/** B5.1a source-management controls; reuses design system; no provider-backup claims. */
export function RetentionControls({ client }: { client: FinancialImportsClient }) {
  const [usage, setUsage] = useState<z.infer<typeof storageSchema> | undefined>(undefined);
  const [quota, setQuota] = useState<z.infer<typeof quotaSchema> | undefined>(undefined);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [kind, setKind] = useState<"statement" | "investment" | "transaction-email">("statement");
  const [idsText, setIdsText] = useState("");
  const [confirmBulk, setConfirmBulk] = useState(false);

  const reload = useCallback(async () => {
    try {
      setUsage(await client.json(storageSchema, "/retention/storage"));
      setQuota(await client.json(quotaSchema, "/retention/objects/quota").catch(() => undefined));
      setError("");
    } catch {
      setError("Could not load storage usage.");
      setUsage((c) => c ?? undefined);
    }
  }, [client]);
  useEffect(() => {
    void Promise.resolve().then(() => reload());
  }, [reload]);

  async function runCleanup(dryRun: boolean) {
    setBusy(true);
    setNote("");
    setError("");
    try {
      const r = await client.json(cleanupSchema, "/retention/cleanup", { dryRun });
      setNote(
        dryRun
          ? "Dry run complete; nothing deleted."
          : `Cleanup done: ${JSON.stringify(r.removed ?? {})}`,
      );
      await reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Cleanup failed; retry.");
    } finally {
      setBusy(false);
    }
  }

  async function bulkDelete() {
    const ids = idsText
      .split(/[\s,]+/)
      .map((x) => x.trim())
      .filter(Boolean);
    if (!ids.length) {
      setError("Enter source ids.");
      return;
    }
    setBusy(true);
    setNote("");
    setError("");
    try {
      const r = await client.json(bulkSchema, "/retention/bulk-delete", { kind, ids });
      setNote(`Deleted ${r.deleted}, failed ${r.failed}.` + (r.failed ? " Retry failed ids." : ""));
      setIdsText("");
      setConfirmBulk(false);
      await reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Bulk deletion failed; retry.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="admin-section space-y-3" aria-labelledby="retention-controls">
      <h2 className="font-semibold" id="retention-controls">
        Source storage &amp; retention
      </h2>
      <p className="text-sm text-muted-foreground">
        Imported PDFs and staged email content stay until you delete them. Deleting a source removes
        its bytes + unnecessary raw content + extracted source text; it keeps approved financial
        records, account balances, required links and necessary deduplication evidence. Shared
        attachments stay while another active import references them.{" "}
        <strong>This does not erase copies in provider backups.</strong>
      </p>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {note && (
        <p role="status" className="text-sm text-muted-foreground">
          {note}
        </p>
      )}
      {usage === undefined && !error && <p role="status">Loading storage usage…</p>}
      {usage && (
        <dl className="grid gap-1 text-sm sm:grid-cols-2">
          <div>Statement source bytes: {fmtBytes(usage.statementSourceBytes)}</div>
          <div>Investment source bytes: {fmtBytes(usage.investmentSourceBytes)}</div>
          <div>Staged attachment bytes: {fmtBytes(usage.stagedAttachmentBytes)}</div>
          <div>Staged email body bytes: {fmtBytes(usage.stagedEmailBodyBytes)}</div>
          <div>Total Panam-stored bytes: {fmtBytes(usage.totalBytes)}</div>
          {quota ? (
            <div data-testid="storage-quota" className="mt-2 space-y-1 text-xs">
              <div>
                Retained source usage: {fmtBytes(quota.sourceDocument.current)} /{" "}
                {fmtBytes(quota.sourceDocument.hard)} hard · {fmtBytes(quota.sourceDocument.soft)}{" "}
                soft · {fmtBytes(quota.sourceDocument.remaining)} remaining
                {quota.sourceDocument.softExceeded ? " · soft limit reached" : ""}
                {quota.sourceDocument.atHard ? " · hard limit reached" : ""}
              </div>
              <div>
                Artwork usage: {fmtBytes(quota.artwork.current)} / {fmtBytes(quota.artwork.hard)}{" "}
                hard · {fmtBytes(quota.artwork.soft)} soft · {fmtBytes(quota.artwork.remaining)}{" "}
                remaining{quota.artwork.softExceeded ? " · soft limit reached" : ""}
                {quota.artwork.atHard ? " · hard limit reached" : ""}
              </div>
              <div>
                Temporary uploads: {fmtBytes(quota.temporary.current)} /{" "}
                {fmtBytes(quota.temporary.hard)} · {fmtBytes(quota.temporary.remaining)} remaining
              </div>
              <div>
                Per file: PDF {fmtBytes(quota.individualPdfBytes)} · artwork{" "}
                {fmtBytes(quota.individualArtworkBytes)}. Per-owner limits don&apos;t guarantee
                project-wide capacity; existing records always readable/exportable/deletable;
                cleanup follows the grace period below.
              </div>
            </div>
          ) : null}
        </dl>
      )}
      {/* bounded cleanup: dry-run first */}
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" disabled={busy} onClick={() => void runCleanup(true)}>
          Dry-run cleanup
        </Button>
        <Button variant="outline" disabled={busy} onClick={() => void runCleanup(false)}>
          Run cleanup
        </Button>
        <span className="text-sm text-muted-foreground">
          Cleanup removes abandoned uploads, unreferenced attachments and expired proofs only after
          the grace period. A dry run only lists eligible items.
        </span>
      </div>
      {/* bulk source deletion (owner-scoped; safe; retryable) */}
      <details className="rounded-md border p-3">
        <summary className="cursor-pointer font-medium">Bulk source deletion</summary>
        <div className="mt-2 space-y-2">
          <label className="block">
            Source kind
            <select
              className={controlClass}
              value={kind}
              onChange={(e) => setKind(e.target.value as typeof kind)}
            >
              <option value="statement">Statement</option>
              <option value="investment">Investment</option>
              <option value="transaction-email">Transaction email</option>
            </select>
          </label>
          <label className="block">
            Source ids (comma/space separated)
            <textarea
              className={controlClass}
              value={idsText}
              onChange={(e) => setIdsText(e.target.value)}
              rows={3}
            />
          </label>
          <p className="text-sm text-muted-foreground">
            Removes Panam’s staged email bodies, PDF bytes and verbatim review excerpts. A shared
            attachment stays until its final active reference is removed. Gmail originals, approved
            financial records, review decisions, source fingerprints and links remain. Saved
            passwords stay until separately deleted.
          </p>
          <div className="flex gap-2">
            <DeleteButton
              label="Delete listed sources"
              disabled={busy}
              onClick={() => setConfirmBulk(true)}
            />
            {confirmBulk && (
              <Button variant="destructive" disabled={busy} onClick={() => void bulkDelete()}>
                Confirm bulk delete
              </Button>
            )}
            {confirmBulk && (
              <Button variant="outline" onClick={() => setConfirmBulk(false)}>
                Cancel
              </Button>
            )}
          </div>
        </div>
      </details>
    </section>
  );
}
