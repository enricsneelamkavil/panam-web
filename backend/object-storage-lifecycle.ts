/**
 * B5.1a.1 — object-storage lifecycle + maintenance (no new infrastructure provider).
 *
 * Reuses existing `panam.objects` + `Storage` (S3-compatible private bucket,
 * existing provider API + auth), `lockWorkspace`, `withOwner`, RLS, owner
 * isolation, staged-migration `cleanup` pattern. DB + object storage are
 * SEPARATE failure domains (NOT one atomic transaction). The locked DB transaction
 * removes metadata and attempts the provider delete. Failed deletes are eligible for retry. No
 * production cleanup execution here; authenticated maintenance + scheduling
 * is a deployment requirement. Does not claim provider backups are erased.
 *
 * Object inventory + reference tracking incl shared + cross-kind; protect
 * active uploads, migration artifacts, recovery checkpoints, recently created;
 * provider-only orphan detection; bounded paginated; dry-run default; 24h
 * grace; never auto-expire active docs; no unrestricted bucket-wide deletion.
 */
import { DeleteObjectCommand, HeadObjectCommand, ListObjectsV2Command } from "@aws-sdk/client-s3";
import type { Pool, PoolClient } from "pg";

import { withOwner } from "./db";
import { lockWorkspace } from "./workspace";
import type { Storage } from "./workspace";

export const OBJECT_GRACE_HOURS = 24;
export const OBJECT_PAGE_LIMIT = 200;

export type ObjectReference =
  | "account_artwork"
  | "upi_logo"
  | "source_document"
  | "sync_artwork"
  | "migration"
  | "recovery"
  | "none";

export type ObjectInventoryItem = {
  key: string;
  owner: string;
  /** null when provider-only (no panam.objects row). */
  objectId: string | null;
  dbManaged: boolean;
  status: "pending" | "ready" | "expired" | null;
  byteLength: number | null;
  lastModifiedMs: number | null;
  references: ObjectReference[];
  referenced: boolean;
  /** recently created within grace; active upload; migration/recovery protected. */
  protectedReason: string | null;
  orphanReason: string | null;
};

export type OrphanPlan = {
  dryRun: boolean;
  scanned: number;
  nextCursor: string | null;
  candidates: ObjectInventoryItem[];
  candidateCount: number;
  eligibleBytes: number;
  /** always false here; deletion is separate explicit step. */
  mutated: boolean;
};

const PROTECTED_PREFIXES = [
  "/initial/",
  "/migration/",
  "/recovery",
  "/recover",
  "/checkpoint",
  "/backup",
];

function isProtectedKey(key: string, owner: string): boolean {
  const rest = key.startsWith(owner + "/") ? key.slice(owner.length + 1) : key;
  // migration + recovery artifacts + temp uploads protected
  return (
    PROTECTED_PREFIXES.some((p) => rest.startsWith(p.replace(/^\//, "")) || key.includes(p)) ||
    /\/migration-uploads\//.test(key)
  );
}

async function references(
  client: PoolClient,
  _owner: string,
  objectId: string | null,
  key: string,
): Promise<ObjectReference[]> {
  const refs: ObjectReference[] = [];
  // shared + cross-kind preserved; not "one reference missing".
  const checks: Array<[ObjectReference, string, string[]]> = [
    [
      "account_artwork",
      "SELECT 1 FROM panam.account_artwork WHERE object_id=$1 LIMIT 1",
      [objectId ?? ""],
    ],
    ["upi_logo", "SELECT 1 FROM panam.upi_logos WHERE object_id=$1 LIMIT 1", [objectId ?? ""]],
    [
      "source_document",
      "SELECT 1 FROM panam.source_documents WHERE object_id=$1 LIMIT 1",
      [objectId ?? ""],
    ],
    [
      "sync_artwork",
      "SELECT 1 FROM panam.sync_changes WHERE jsonb_path_exists(changes,'$.** ? (@ == $id)',jsonb_build_object('id',$1::text)) LIMIT 1",
      [objectId ?? ""],
    ],
  ];
  if (objectId)
    for (const [name, sql, params] of checks)
      if ((await client.query(sql, params)).rowCount) refs.push(name);
  // migration artifacts protected; migration bytes are DB-side (migration_chunks), not object keys.
  if (isProtectedKey(key, _owner)) refs.push("migration");
  return refs;
}

export function objectStorageLifecycle(db: Pool, storage: Storage) {
  async function locked<T>(owner: string, work: (client: PoolClient) => Promise<T>) {
    return withOwner(db, owner, async (client) => {
      await lockWorkspace(client, owner);
      return work(client);
    });
  }

  return {
    /** bounded paginated inventory + orphan detection; read-only; no mutation. */
    async inventoryAndOrphans(
      owner: string,
      opts: {
        cursor?: string;
        limit?: number;
        graceHours?: number;
        includeProviderOnly?: boolean;
      } = {},
    ): Promise<OrphanPlan> {
      const limit = Math.min(opts.limit ?? OBJECT_PAGE_LIMIT, OBJECT_PAGE_LIMIT);
      const graceMs = (opts.graceHours ?? OBJECT_GRACE_HOURS) * 3600_000;
      const cutoff = Date.now() - graceMs;
      return locked(owner, async (client) => {
        const page = await storage.client.send(
          new ListObjectsV2Command({
            Bucket: storage.bucket,
            Prefix: `${owner}/`,
            MaxKeys: limit,
            ...(opts.cursor ? { ContinuationToken: opts.cursor } : {}),
          }),
        );
        const objects = page.Contents ?? [];
        const items: ObjectInventoryItem[] = [];
        for (const obj of objects) {
          const key = obj.Key;
          if (!key) continue;
          const lastModifiedMs = obj.LastModified?.getTime() ?? null;
          // DB row (owner-scoped; not "one reference missing")
          const dbRow = (
            await client.query<{ id: string; status: string; byte_length: string }>(
              "SELECT id,status,byte_length FROM panam.objects WHERE owner_id=$1 AND object_key=$2",
              [owner, key],
            )
          ).rows[0];
          const objectId = dbRow?.id ?? null;
          const refs = await references(client, owner, objectId, key);
          const protectedKey = isProtectedKey(key, owner);
          const recent = lastModifiedMs != null && lastModifiedMs > cutoff;
          const activeUpload = dbRow?.status === "pending";
          const referenced = refs.length > 0 || (!!dbRow && refs.length > 0);
          let protectedReason: string | null = null;
          if (protectedKey) protectedReason = "migration/recovery/temp protected";
          else if (recent) protectedReason = "within grace period";
          else if (activeUpload) protectedReason = "active upload";
          else if (refs.length > 0) protectedReason = "referenced (shared/cross-kind preserved)";
          const dbManaged = !!dbRow;
          const orphan =
            !referenced && !protectedReason && !protectedKey && !recent && !activeUpload
              ? dbManaged
                ? "unreferenced database-managed object past grace"
                : "provider-only orphan (no panam.objects row / no reference) past grace"
              : null;
          // safe condition: not referenced + past grace + not protected + NOT active upload + not provider-only-while-db-managed...
          const safe = orphan != null;
          if (!safe) continue;
          items.push({
            key,
            owner,
            objectId,
            dbManaged,
            status: (dbRow?.status as ObjectInventoryItem["status"]) ?? null,
            byteLength: dbRow ? Number(dbRow.byte_length) : (obj.Size ?? null),
            lastModifiedMs,
            references: refs,
            referenced,
            protectedReason,
            orphanReason: orphan,
          });
        }
        return {
          dryRun: true,
          scanned: objects.length,
          nextCursor: page.NextContinuationToken ?? null,
          candidates: items,
          candidateCount: items.length,
          eligibleBytes: items.reduce((a, b) => a + (b.byteLength ?? 0), 0),
          mutated: false,
        };
      });
    },

    /**
     * Physical retry-safe deletion of eligible unreferenced objects. DB + storage
     * separate failure domains. Remove metadata before the provider call inside the
     * locked transaction; retry-safe; missing object safe; provider
     * error safe (retry later); never delete referenced/shared/active/migration.
     */
    async physicalDelete(
      owner: string,
      keys: string[],
      opts: { graceHours?: number; dryRun?: boolean } = {},
    ) {
      const dryRun = opts.dryRun ?? true; // dry-run default
      const graceMs = (opts.graceHours ?? OBJECT_GRACE_HOURS) * 3600_000;
      const unique = [...new Set(keys)].slice(0, OBJECT_PAGE_LIMIT);
      if (dryRun)
        return {
          dryRun: true,
          requested: unique.length,
          removed: 0,
          results: unique.map((key) => ({ key, status: "dry-run" as const })),
        };
      return locked(owner, async (client) => {
        const results: Array<{ key: string; status: string }> = [];
        let removed = 0;
        for (const key of unique) {
          // owner-scope: never delete another owner's object
          if (!key.startsWith(owner + "/")) {
            results.push({ key, status: "denied-cross-owner" });
            continue;
          }
          // revalidate eligibility under owner lock (concurrent-upload + reference safe; not provider-only-loss)
          const dbRow = (
            await client.query<{ id: string; object_key: string }>(
              "SELECT id,object_key FROM panam.objects WHERE owner_id=$1 AND object_key=$2",
              [owner, key],
            )
          ).rows[0];
          const objectId = dbRow?.id ?? null;
          const refs = await references(client, owner, objectId, key);
          const protectedKey = isProtectedKey(key, owner);
          // recently created / active upload re-check (object-storage last-modified + pending)
          let recent = false;
          let activeUpload = false;
          try {
            const head = await storage.client.send(
              new HeadObjectCommand({ Bucket: storage.bucket, Key: key }),
            );
            recent = !!head.LastModified && head.LastModified.getTime() > Date.now() - graceMs;
          } catch (error) {
            // A missing object can be cleaned up. Other failures leave its age unknown.
            const status = (error as { $metadata?: { httpStatusCode?: number } } | null)
              ?.$metadata?.httpStatusCode;
            if (status !== 404) {
              results.push({ key, status: "object-storage-error-retry" });
              continue;
            }
          }
          const statusRow = objectId
            ? (
                await client.query<{ status: string }>(
                  "SELECT status FROM panam.objects WHERE owner_id=$1 AND id=$2",
                  [owner, objectId],
                )
              ).rows[0]?.status
            : null;
          activeUpload = statusRow === "pending";
          if (refs.length > 0 || protectedKey || recent || activeUpload) {
            results.push({ key, status: "protected" });
            continue;
          }

          // 1. Remove metadata in the locked transaction after checking references.
          if (objectId) {
            const stillRef = await references(client, owner, objectId, key);
            if (stillRef.length === 0)
              await client.query("DELETE FROM panam.objects WHERE owner_id=$1 AND id=$2", [
                owner,
                objectId,
              ]);
            else {
              results.push({ key, status: "protected-recheck" });
              continue;
            }
          }
          // 2. physical object removal second; retry-safe + missing safe; provider error recoverable
          try {
            await storage.client.send(
              new DeleteObjectCommand({ Bucket: storage.bucket, Key: key }),
            );
            removed++;
            results.push({ key, status: "removed" });
          } catch {
            results.push({
              key,
              status: "object-storage-error-retry",
            }); // The next inventory can rediscover the provider object.
          }
        }
        return { dryRun: false, removed, results };
      });
    },

    /** bounded maintenance entrypoint (schedulable; authenticated owner; not cross-owner). */
    async runMaintenance(
      owner: string,
      opts: { dryRun?: boolean; graceHours?: number; limit?: number; cursor?: string } = {},
    ) {
      const plan = await this.inventoryAndOrphans(owner, {
        ...(opts.cursor !== undefined ? { cursor: opts.cursor } : {}),
        ...(opts.limit !== undefined ? { limit: opts.limit } : {}),
        ...(opts.graceHours !== undefined ? { graceHours: opts.graceHours } : {}),
      });
      if (opts.dryRun ?? true) return { dryRun: true, plan, removed: 0 };
      const keys = plan.candidates.map((c) => c.key);
      const result = await this.physicalDelete(owner, keys, {
        ...(opts.graceHours !== undefined ? { graceHours: opts.graceHours } : {}),
        dryRun: false,
      });
      return { dryRun: false, plan, removed: result.removed ?? 0, results: result.results };
    },

    /** B5.4b.1 per-owner quota: retained source + artwork + temporary + soft/hard + remaining; server-reported; no ledger effect. */
    async quota(owner: string) {
      const { ownerStorageUsage, storageQuotaConfig, evaluateQuota } = await import("./storage-quota");
      return locked(owner, async (client) => {
        const usage = await ownerStorageUsage(client, owner);
        const cfg = storageQuotaConfig();
        const wrap = (category: "source_document" | "artwork" | "temporary", current: number, soft: number, hard: number) => {
          const check = evaluateQuota(category, current, 0, cfg);
          return { ...check, current, soft, hard, remaining: Math.max(0, hard - current), softExceeded: current > soft, atHard: current >= hard };
        };
        return {
          sourceDocument: wrap("source_document", usage.sourceDocumentBytes, cfg.sourceDocSoftBytes, cfg.sourceDocHardBytes),
          artwork: wrap("artwork", usage.artworkBytes, cfg.artworkSoftBytes, cfg.artworkHardBytes),
          temporary: wrap("temporary", usage.temporaryBytes, cfg.temporaryHardBytes, cfg.temporaryHardBytes),
          individualPdfBytes: cfg.individualPdfBytes,
          individualArtworkBytes: cfg.individualArtworkBytes,
          usage,
          note: "Per-owner logical; not project-wide; ledger unaffected; no auto-delete; existing over-limit retains read/export/delete.",
        };
      });
    },

    /** storage usage: logical referenced vs physical measurable; upload limits; not provider backups. */
    async storageUsage(owner: string) {
      return locked(owner, async (client) => {
        const referencedLogical = Number(
          (
            await client.query<{ b: string }>(
              "SELECT coalesce(sum(byte_length),0)::bigint b FROM panam.objects WHERE status='ready'",
            )
          ).rows[0]?.b ?? "0",
        );
        const physical = await storage.client
          .send(
            new ListObjectsV2Command({
              Bucket: storage.bucket,
              Prefix: `${owner}/`,
              MaxKeys: OBJECT_PAGE_LIMIT,
            }),
          )
          .catch(() => ({ Contents: [] }));
        const physicalBytes = (physical.Contents ?? []).reduce((a, o) => a + (o.Size ?? 0), 0);
        return {
          referencedLogicalBytes: referencedLogical,
          physicalObjectBytes: physicalBytes,
          providerBackupsNotMeasured: true,
          note: "Panam-stored; not provider backups.",
        };
      });
    },
  };
}
