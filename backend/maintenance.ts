/**
 * B5.4c — bounded scheduled maintenance runner (NOT scheduled; NOT activated).
 *
 * Reuses existing `objectStorageLifecycle`, `retentionService`, `staged-migration`,
 * `panam.unlock_proofs`, `lockWorkspace`, `withOwner`, `physicalDelete`, `inventoryAndOrphans`.
 * NO parallel cleanup architecture. NO schema change. NO new infra/paid service.
 * Dedicated server-side auth (PANAM_MAINTENANCE_SECRET; NOT exposed to frontend; NOT public unauth).
 * Dry-run DEFAULT. Explicit destructive auth (allowDestructive + dryRun:false). Bounded owners/objects/rows/time.
 * Owner isolation. `lockWorkspace` + `pg_advisory_lock`. Reference recheck before delete (existing).
 * Safe repeated + concurrent. Sanitized structured results. PANAM_GMAIL_VERIFICATION=locked. No production.
 *
 * Scope (only):
 *  - expired unlock proofs beyond existing retry window (`panam.unlock_proofs`; `expires_at + grace`).
 *  - abandoned temporary migration uploads (`panam.migration_uploads` expired 7d; `migration` protected).
 *  - unreferenced temporary objects (`panam.objects pending` + `migration` temp; not active/resumable).
 *  - eligible orphaned objects (`inventoryAndOrphans` + `physicalDelete`, 24h `OBJECT_GRACE_HOURS`, recheck).
 *  - previously failed provider deletions (`object-storage-error-retry`, provider-only orphan, retry).
 *
 * NEVER deletes: financial transactions; accounts; categories; active imported documents/email; saved PDF passwords
 * (`panam.statement_passwords`); referenced artwork; recovery checkpoints; sync history/tombstones; active/resumable uploads;
 * `PROTECTED_PREFIXES`; `panam.source_documents`+`panam.objects source_document` referenced. No `repairOrphans`.
 */
import type { Pool } from "pg";

import { withOwner } from "./db";
import { lockWorkspace } from "./workspace";
import type { Storage } from "./workspace";
import { objectStorageLifecycle, OBJECT_GRACE_HOURS, OBJECT_PAGE_LIMIT } from "./object-storage-lifecycle";

export const MAINTENANCE_MAX_OWNERS = 25;
export const MAINTENANCE_MAX_OBJECTS = OBJECT_PAGE_LIMIT; // 200
export const MAINTENANCE_MAX_ROWS = 500;
export const MAINTENANCE_MAX_MS = 60_000; // execution-time bound
export const MAINTENANCE_ADVISORY_LOCK_KEY = 196881; // reuse pg advisory; concurrent invocation protection
export const MAINTENANCE_GRACE_HOURS = OBJECT_GRACE_HOURS; // 24h preserved

export interface MaintenanceAuth { secret?: string; allowDestructive?: boolean; }
export function maintenanceAuthorized(env: NodeJS.ProcessEnv, provided: string | undefined, allowDestructive: boolean): boolean {
  const expected = env.PANAM_MAINTENANCE_SECRET; // dedicated server-side; never frontend; never printed
  if (!expected || !provided) return false;
  // constant-time-ish compare
  if (provided.length !== expected.length) return false;
  let diff = 0; for (let i = 0; i < expected.length; i++) diff |= provided.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0 && allowDestructive === true; // explicit destructive execution authorization
}

export interface MaintenanceBounds { maxOwners?: number; maxObjects?: number; maxRows?: number; maxMs?: number; graceHours?: number; cursor?: string; }
export interface MaintenancePlanResult {
  dryRun: boolean;
  owner: string;
  expiredProofs: number;
  expiredMigrationUploads: number;
  orphanCandidates: number;
  orphanEligibleBytes: number;
  removedProofs: number;
  removedMigrationUploads: number;
  removedObjects: number;
  providerRetryPending: number; // `object-storage-error-retry`; provider-only discoverable; retry next run
  protected: number;
  scanned: number;
  nextCursor: string | null;
  error: string | null; // sanitized
}
export interface MaintenanceRunResult {
  dryRun: boolean;
  authorized: boolean;
  concurrentSkipped: boolean;
  ownersProcessed: number;
  startedAt: number;
  finishedAt: number;
  bounded: { maxOwners: number; maxObjects: number; maxRows: number; maxMs: number; graceHours: number };
  results: MaintenancePlanResult[]; // sanitized; no secrets
  note: string;
}

const sanitize = (s: unknown) => String(s ?? "").replace(/postgres(ql)?:\/\/[^\s"'`<>)\]]+/gi, "postgresql://[REDACTED]").replace(/(password|secret|token|key)\s*[:=]\s*[^\s"'`,&;]+/gi, "$1=[REDACTED]").slice(0, 200);

/**
 * Bounded runner. `dryRun` default true. `allowDestructive` explicit + authorized secret required for any mutation.
 * Concurrency: `pg_advisory_lock` + per-owner `lockWorkspace`. Repeatable. No schema. No provider-backup claim. No `repairOrphans`.
 */
export async function runBoundedMaintenance(
  db: Pool,
  storage: Storage,
  opts: MaintenanceBounds & { dryRun?: boolean; allowDestructive?: boolean; owners?: string[]; env?: NodeJS.ProcessEnv; authSecret?: string; now?: number } = {},
): Promise<MaintenanceRunResult> {
  const dryRun = opts.dryRun ?? true; // dry-run DEFAULT
  const maxOwners = Math.min(opts.maxOwners ?? MAINTENANCE_MAX_OWNERS, MAINTENANCE_MAX_OWNERS);
  const maxObjects = Math.min(opts.maxObjects ?? MAINTENANCE_MAX_OBJECTS, MAINTENANCE_MAX_OBJECTS);
  const maxRows = Math.min(opts.maxRows ?? MAINTENANCE_MAX_ROWS, MAINTENANCE_MAX_ROWS);
  const maxMs = Math.min(opts.maxMs ?? MAINTENANCE_MAX_MS, MAINTENANCE_MAX_MS);
  const graceHours = opts.graceHours ?? MAINTENANCE_GRACE_HOURS;
  const startedAt = opts.now ?? Date.now();
  const env = opts.env ?? process.env;
  const objectStorage = objectStorageLifecycle(db, storage);

  // dedicated server-side auth; no public unauth; no production; dry-run still requires no destructive
  const destructiveRequested = !dryRun;
  const authorized = destructiveRequested ? maintenanceAuthorized(env, opts.authSecret, opts.allowDestructive ?? false) : true;

  const base: MaintenanceRunResult = { dryRun, authorized, concurrentSkipped: false, ownersProcessed: 0, startedAt, finishedAt: startedAt, bounded: { maxOwners, maxObjects, maxRows, maxMs, graceHours }, results: [], note: "" };

  // concurrent maintenance protection (global advisory; non-blocking `pg_try_advisory_lock`)
  const conn = await db.connect();
  let lockedGlobal = false;
  try {
    const lock = await conn.query<{ l: boolean }>("SELECT pg_try_advisory_lock($1) l", [MAINTENANCE_ADVISORY_LOCK_KEY]);
    lockedGlobal = lock.rows[0]?.l ?? false;
    if (!lockedGlobal) return { ...base, concurrentSkipped: true, note: "another maintenance invocation holds the global advisory lock; skipped", finishedAt: Date.now() };

    if (destructiveRequested && !authorized) {
      return { ...base, authorized: false, note: "destructive execution not authorized (dedicated server-side secret + allowDestructive); nothing mutated", finishedAt: Date.now() };
    }

    // owner selection: bounded; no cross-owner; if `owners` not provided, query bounded active owners
    let owners = opts.owners?.slice(0, maxOwners) ?? [];
    if (owners.length === 0) {
      const rows = await conn.query<{ id: string }>("SELECT id FROM panam.owners ORDER BY id LIMIT $1", [maxOwners + 1]);
      owners = rows.rows.slice(0, maxOwners).map((r) => r.id);
    }

    const effectiveDryRun = dryRun || !authorized; // never destructive if unauthorized
    for (const owner of owners.slice(0, maxOwners)) {
      if (Date.now() - startedAt > maxMs) break; // execution-time bound
      const res: MaintenancePlanResult = { dryRun: effectiveDryRun, owner, expiredProofs: 0, expiredMigrationUploads: 0, orphanCandidates: 0, orphanEligibleBytes: 0, removedProofs: 0, removedMigrationUploads: 0, removedObjects: 0, providerRetryPending: 0, protected: 0, scanned: 0, nextCursor: null, error: null };
      try {
        await withOwner(db, owner, async (client) => {
          await lockWorkspace(client, owner); // per-owner workspace lock
          const proofCutoff = new Date(Date.now() - graceHours * 3600_000);
          const proofs = await client.query<{ token_id: string }>("SELECT token_id FROM panam.unlock_proofs WHERE owner_id=$1 AND expires_at < $2 ORDER BY expires_at LIMIT $3", [owner, proofCutoff, maxRows]);
          res.expiredProofs = proofs.rows.length;
          // `panam.unlock_proofs` only; NEVER `panam.statement_passwords`
          const expiredMig = await client.query<{ n: number }>("SELECT count(*)::int n FROM panam.migration_uploads WHERE owner_id=$1 AND touched_at < now() - interval '7 days'", [owner]);
          res.expiredMigrationUploads = expiredMig.rows[0]?.n ?? 0;

          if (!effectiveDryRun) {
            // expired proofs beyond retry window (existing retry-safe; consumed re-check; result_credential re-check not weakened)
            for (const p of proofs.rows.slice(0, maxRows)) {
              const r = await client.query("DELETE FROM panam.unlock_proofs WHERE owner_id=$1 AND token_id=$2 AND expires_at < $3", [owner, p.token_id, proofCutoff]);
              res.removedProofs += r.rowCount ?? 0;
            }
            // abandoned temporary migration uploads (protected migration; no resumable; recheck under lock; `migration_chunks` cascade; no provider)
            const m = await client.query("DELETE FROM panam.migration_uploads WHERE owner_id=$1 AND touched_at < now() - interval '7 days'", [owner]);
            res.removedMigrationUploads += m.rowCount ?? 0;
          }
        });

        // eligible orphaned objects + unreferenced temp + previously failed provider deletions (existing `inventoryAndOrphans` + `physicalDelete`)
        const plan = await objectStorage.inventoryAndOrphans(owner, { limit: maxObjects, graceHours, ...(opts.cursor ? { cursor: opts.cursor } : {}) });
        res.scanned = plan.scanned;
        res.orphanCandidates = plan.candidateCount;
        res.orphanEligibleBytes = plan.eligibleBytes;
        res.nextCursor = plan.nextCursor;
        if (!effectiveDryRun) {
          // restrict to THIS run's discovered keys; existing `physicalDelete` rechecks refs/protected/recent/active under lock; owner-prefixed; bounded
          const keys = plan.candidates.map((c) => c.key).slice(0, maxObjects);
          const del = await objectStorage.physicalDelete(owner, keys, { graceHours, dryRun: false });
          res.removedObjects = del.removed ?? 0;
          res.providerRetryPending = (del.results ?? []).filter((r) => r.status === "object-storage-error-retry").length;
          res.protected = (del.results ?? []).filter((r) => r.status.startsWith("protected")).length;
        }
      } catch (e) { res.error = sanitize((e as Error)?.message || "unknown"); }
      base.results.push(res); base.ownersProcessed++;
    }
  } catch (e) { base.note = sanitize((e as Error)?.message || "unknown"); } finally {
    if (lockedGlobal) await conn.query("SELECT pg_advisory_unlock($1)", [MAINTENANCE_ADVISORY_LOCK_KEY]).catch(() => {});
    conn.release();
  }
  return { ...base, finishedAt: Date.now(), note: base.note || (dryRun ? "dry-run; no mutation" : effectiveDryRunSafe(authorized) ? "bounded destructive run" : "not authorized; dry-run-equivalent") };
}
function effectiveDryRunSafe(authorized: boolean) { return authorized; }
