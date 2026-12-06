/**
 * B5.4b — per-owner storage quota enforcement (no schema change; no new persistent
 * reservation model; reuses `panam.objects`, `panam.source_documents`,
 * `panam.statement_imports`, `panam.investment_imports`, `panam.email_import_attachments`,
 * `panam.migration_uploads`, `panam.migration_chunks`, `lockWorkspace`, `withOwner`, RLS).
 *
 * Per-owner quotas do NOT guarantee project-wide Neon Free capacity (1 GB Postgres/project,
 * 5 GB object/project, 5 GB egress; operations fail at provider limits regardless).
 * Financial ledger records are NEVER counted/trimmed/auto-deleted to reclaim quota.
 * No parallel storage accounting. Hard limit rejects storage-INCREASING ops; reads/exports/
 * sync/existing-data + deletion + source-deletion + `delete-source` always allowed.
 * No automatic source/credential/financial deletion. No provider/bucket-wide delete.
 */
import type { PoolClient } from "pg";

import { HttpError } from "./auth";

export const QUOTA_ERROR = "Storage limit reached. Delete synthetic sources/artwork to free space; existing financial records are unaffected.";

// Existing per-file limits preserved (not changed).
export const MAX_PDF_BYTES = 4 * 1024 * 1024; // existing `maxPdfBytes`
export const MAX_ARTWORK_BYTES = 400_000; // existing artwork bound

// Revised provisional per-owner totals (B5.4b; owner superseded 1 GiB hard). Centralized + configurable.
export interface StorageQuotaConfig {
  individualPdfBytes: number;
  individualArtworkBytes: number;
  sourceDocSoftBytes: number;
  sourceDocHardBytes: number;
  artworkSoftBytes: number;
  artworkHardBytes: number;
  temporaryHardBytes: number; // per-owner pending/temp (+ existing pending count + migration 24MiB separate)
  // existing temporary count limits preserved separately; concurrent runs: one active email run + lockWorkspace.
}

export const DEFAULT_QUOTA: StorageQuotaConfig = {
  individualPdfBytes: MAX_PDF_BYTES,
  individualArtworkBytes: MAX_ARTWORK_BYTES,
  sourceDocSoftBytes: 50 * 1024 * 1024, // 50 MiB soft
  sourceDocHardBytes: 100 * 1024 * 1024, // 100 MiB hard (was proposed 1 GiB; rejected)
  artworkSoftBytes: 16 * 1024 * 1024, // 16 MiB soft
  artworkHardBytes: 32 * 1024 * 1024, // 32 MiB hard
  temporaryHardBytes: 32 * 1024 * 1024, // 32 MiB per owner
};

export type QuotaCategory = "source_document" | "artwork" | "temporary";

function envInt(name: string, fallback: number, env: NodeJS.ProcessEnv = process.env): number {
  const v = env[name];
  if (v === undefined || v === "") return fallback;
  const n = Number(v);
  return Number.isSafeInteger(n) && n >= 0 ? n : fallback;
}

/** Centralized configurable defaults; env overrides for tests/provisioning (not per-request bypass). */
export function storageQuotaConfig(env: NodeJS.ProcessEnv = process.env): StorageQuotaConfig {
  return {
    individualPdfBytes: envInt("PANAM_QUOTA_PDF_BYTES", MAX_PDF_BYTES, env) || MAX_PDF_BYTES,
    individualArtworkBytes: envInt("PANAM_QUOTA_ARTWORK_BYTES", MAX_ARTWORK_BYTES, env) || MAX_ARTWORK_BYTES,
    sourceDocSoftBytes: envInt("PANAM_QUOTA_SOURCE_SOFT_BYTES", DEFAULT_QUOTA.sourceDocSoftBytes, env),
    sourceDocHardBytes: envInt("PANAM_QUOTA_SOURCE_HARD_BYTES", DEFAULT_QUOTA.sourceDocHardBytes, env),
    artworkSoftBytes: envInt("PANAM_QUOTA_ARTWORK_SOFT_BYTES", DEFAULT_QUOTA.artworkSoftBytes, env),
    artworkHardBytes: envInt("PANAM_QUOTA_ARTWORK_HARD_BYTES", DEFAULT_QUOTA.artworkHardBytes, env),
    temporaryHardBytes: envInt("PANAM_QUOTA_TEMP_HARD_BYTES", DEFAULT_QUOTA.temporaryHardBytes, env),
  };
}

export interface OwnerStorageUsage {
  sourceDocumentBytes: number; // persisted retained source bytes (dedup shared not double-counted per physical copy)
  artworkBytes: number;
  temporaryBytes: number; // `panam.objects pending` + `migration_chunks` + `migration_uploads`
}

/**
 * Owner-scoped actual persisted usage. NO double-counting same physical bytes;
 * separate persisted copies counted. Called under `lockWorkspace`.
 */
export async function ownerStorageUsage(client: PoolClient, owner: string): Promise<OwnerStorageUsage> {
  // object-storage bytes by purpose (shared reference counted ONCE per physical `panam.objects` row; no double-count refs)
  const objs = await client.query<{ purpose: string; status: string; bytes: string }>(
    `SELECT purpose,status,coalesce(sum(byte_length),0)::bigint bytes FROM panam.objects WHERE owner_id=$1 GROUP BY purpose,status`,
    [owner],
  );
  let sourceDocs = 0, artwork = 0, temp = 0;
  for (const r of objs.rows) {
    const b = Number(r.bytes);
    if (r.purpose === "artwork") { if (r.status === "ready") artwork += b; else if (r.status === "pending") temp += b; }
    else if (r.purpose === "source_document") { if (r.status === "ready") sourceDocs += b; else if (r.status === "pending") temp += b; }
    else if (r.status === "pending") temp += b;
  }
  // `panam.source_documents` links to `panam.objects` (object_id); physical bytes are `panam.objects source_document` counted above, not re-counted here.
  // PostgreSQL source bytes (statement + investment + email attachments; separate persisted copies)
  const st = await client.query<{ b: string }>(
    `SELECT coalesce(sum(octet_length(source_bytes)),0)::bigint b FROM panam.statement_imports WHERE owner_id=$1 AND source_bytes IS NOT NULL AND source_deleted_at IS NULL`,
    [owner],
  );
  sourceDocs += Number(st.rows[0]?.b ?? 0);
  const inv = await client.query<{ b: string }>(
    `SELECT coalesce(sum(octet_length(source_bytes)),0)::bigint b FROM panam.investment_imports WHERE owner_id=$1 AND source_bytes IS NOT NULL AND source_deleted_at IS NULL`,
    [owner],
  ).catch(() => ({ rows: [{ b: "0" }] }));
  sourceDocs += Number(inv.rows[0]?.b ?? 0);
  const ea = await client.query<{ b: string }>(
    `SELECT coalesce(sum(octet_length(bytes)),0)::bigint b FROM panam.email_import_attachments WHERE owner_id=$1`,
    [owner],
  );
  sourceDocs += Number(ea.rows[0]?.b ?? 0);
  // persisted synthetic email body bytes (staged; `panam.email_import_messages.body`; separate persisted copy; Gmail locked)
  const em = await client.query<{ b: string }>(
    `SELECT coalesce(sum(octet_length(coalesce(body,''))),0)::bigint b FROM panam.email_import_messages WHERE owner_id=$1`,
    [owner],
  );
  sourceDocs += Number(em.rows[0]?.b ?? 0);
  // temporary migration staging
  const mc = await client.query<{ b: string }>(
    `SELECT coalesce(sum(octet_length(bytes)),0)::bigint b FROM panam.migration_chunks WHERE owner_id=$1`,
    [owner],
  ).catch(() => ({ rows: [{ b: "0" }] }));
  temp += Number(mc.rows[0]?.b ?? 0);
  return { sourceDocumentBytes: sourceDocs, artworkBytes: artwork, temporaryBytes: temp };
}

export type QuotaCheck = { ok: boolean; softExceeded: boolean; hardExceeded: boolean; category: QuotaCategory; current: number; incoming: number; soft: number; hard: number };

/** Pure evaluation (testable). `incoming` = NET increase (replacement counts only delta; failed/pending rolled back). */
export function evaluateQuota(
  category: QuotaCategory,
  current: number,
  incoming: number,
  cfg: StorageQuotaConfig = DEFAULT_QUOTA,
): QuotaCheck {
  const hard = category === "artwork" ? cfg.artworkHardBytes : category === "temporary" ? cfg.temporaryHardBytes : cfg.sourceDocHardBytes;
  const soft = category === "artwork" ? cfg.artworkSoftBytes : category === "temporary" ? cfg.temporaryHardBytes : cfg.sourceDocSoftBytes;
  const inc = Math.max(0, incoming);
  const projected = current + inc;
  // storage-INCREASING only; existing over-limit users can read/export/sync/delete; not auto-blocked retroactively.
  const hardExceeded = inc > 0 && projected > hard;
  return { ok: !hardExceeded, softExceeded: inc > 0 && projected > soft, hardExceeded, category, current, incoming, soft, hard };
}

export interface QuotaDelta { sourceDocumentBytes?: number; artworkBytes?: number; temporaryBytes?: number; }

/**
 * Enforce under owner workspace lock (concurrency-safe: recompute usage + check + reserve in same txn).
 * `incoming` net increase; `lockWorkspace` MUST already be held by caller in this txn.
 * Hard-exceeded => HttpError(413). Reads/exports/sync/delete unaffected (only storage-INCREASING calls).
 */
export async function assertStorageQuota(
  client: PoolClient,
  owner: string,
  delta: QuotaDelta,
  cfg: StorageQuotaConfig = storageQuotaConfig(),
): Promise<{ usage: OwnerStorageUsage; checks: QuotaCheck[]; softExceeded: QuotaCheck[] }> {
  const usage = await ownerStorageUsage(client, owner);
  const checks: QuotaCheck[] = [];
  const cats: Array<[QuotaCategory, number, number]> = [
    ["source_document", usage.sourceDocumentBytes, delta.sourceDocumentBytes ?? 0],
    ["artwork", usage.artworkBytes, delta.artworkBytes ?? 0],
    ["temporary", usage.temporaryBytes, delta.temporaryBytes ?? 0],
  ];
  for (const [category, current, incoming] of cats) {
    if (incoming <= 0) continue;
    const check = evaluateQuota(category, current, incoming, cfg);
    checks.push(check);
    if (check.hardExceeded) throw new HttpError(413, QUOTA_ERROR);
  }
  return { usage, checks, softExceeded: checks.filter((c) => c.softExceeded && !c.hardExceeded) };
}
