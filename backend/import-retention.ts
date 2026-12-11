/**
 * B5.1a — Financial Import retention + shared source lifecycle + bounded cleanup.
 *
 * Retention policy (documented in docs/14-known-issues.md + backend plan):
 * - Imported PDFs + email content stay until owner explicitly deletes source.
 * - Approved financial records survive source deletion.
 * - After source deletion retain only necessary dedup fingerprints + financial
 *   linkage + minimal review evidence; remove raw email content + extracted
 *   source text + document bytes.
 * - Never modify/delete original Gmail messages (we only clear Panam's staged copy).
 * - Saved PDF credentials until explicitly deleted.
 * - Expired unlock proofs eligible cleanup after safe retry-retention.
 * - Abandoned uploads + unreferenced objects eligible after documented grace.
 * - No automatic expiration of active financial documents.
 *
 * Reuses withOwner, lockWorkspace, RLS, shared staged-attachment reference
 * protection (incl. cross-kind statement/investment), `applied`-safe ledger
 * (nothing here touches panam.transactions/investments/accounts). No investment
 * model change. Bounded, retry-safe, dry-run, concurrency-safe. No new
 * infrastructure provider or paid scheduler. No Gmail mutation.
 */
import type { Pool, PoolClient } from "pg";
import { z } from "zod";

import { HttpError } from "./auth";
import { withOwner } from "./db";
import { lockWorkspace } from "./workspace";

/** documented grace period for abandoned uploads + unreferenced objects + proof retry retention. */
export const DEFAULT_GRACE_HOURS = 24;
export const DEFAULT_BATCH_LIMIT = 200;

export type ImportKind = "statement" | "investment" | "transaction-email";
type DocumentKind = Exclude<ImportKind, "transaction-email">;

const documents = {
  statement: {
    table: "statement_imports",
    lines: "statement_review_lines",
    documentId: "statement_id",
    provenance: "fieldProvenance",
    approved: "decision='imported'",
  },
  investment: {
    table: "investment_imports",
    lines: "investment_review_lines",
    documentId: "import_id",
    provenance: "provenance",
    approved: "(decision='applied' OR transaction_id IS NOT NULL)",
  },
} as const;

const unreferencedAttachment = `
  NOT EXISTS (SELECT 1 FROM panam.statement_imports s
    WHERE s.owner_id=a.owner_id AND s.attachment_id=a.id AND s.source_deleted_at IS NULL)
  AND NOT EXISTS (SELECT 1 FROM panam.investment_imports i
    WHERE i.owner_id=a.owner_id AND i.attachment_id=a.id AND i.source_deleted_at IS NULL)`;

/** Called under the workspace lock after validating a local PDF upload. */
export async function restoreDocumentSource(
  client: PoolClient,
  owner: string,
  kind: DocumentKind,
  id: string,
  sha: string,
  bytes: Buffer,
) {
  const { table, lines, documentId, approved } = documents[kind];
  const source = (
    await client.query<{ source_deleted_at: Date | null; has_approval: boolean }>(
      `SELECT source_deleted_at, EXISTS (SELECT 1 FROM panam.${lines} l
         WHERE l.owner_id=d.owner_id AND l.${documentId}=d.id AND ${approved}) AS has_approval
       FROM panam.${table} d WHERE id=$1 AND sha256=decode($2,'hex')`,
      [id, sha],
    )
  ).rows[0];
  if (!source) throw new HttpError(404, "Choose the original, byte-identical PDF for this review.");
  // Approval already locks re-extraction, so restoring the file cannot create fresh review rows.
  if (!source.has_approval)
    throw new HttpError(409, "Source restoration requires a review with an approved row.");
  if (!source.source_deleted_at) return { id, duplicate: true, restored: false };
  const { assertStorageQuota } = await import("./storage-quota");
  await assertStorageQuota(client, owner, { sourceDocumentBytes: bytes.length });
  await client.query(
    `UPDATE panam.${table} SET source_bytes=$2,source_deleted_at=NULL WHERE id=$1`,
    [id, bytes],
  );
  return { id, duplicate: true, restored: true };
}

/** Reject a staged upload if cleanup or source deletion won the workspace lock first. */
export async function requireStagedAttachment(
  client: PoolClient,
  attachmentId: string,
  messageId: string | null,
  sha: string,
) {
  const current = await client.query(
    "SELECT 1 FROM panam.email_import_attachments WHERE id=$1 AND message_id=$2 AND sha256=$3",
    [attachmentId, messageId, sha],
  );
  if (!current.rowCount) throw new HttpError(404, "This staged attachment is no longer available.");
}

export function retentionService(db: Pool) {
  async function locked<T>(owner: string, work: (client: PoolClient) => Promise<T>) {
    return withOwner(db, owner, async (client) => {
      await lockWorkspace(client, owner);
      return work(client);
    });
  }

  return {
    // ---------------------------------------------------------------------
    // Individual source deletion (shared lifecycle; reuses existing semantics).
    // ---------------------------------------------------------------------
    async deleteStatementSource(owner: string, id: string) {
      // shared lifecycle reusing existing statement source-deletion semantics (single transaction).
      return locked(owner, (client) => purgeDocument(client, "statement", id));
    },
    async deleteInvestmentSource(owner: string, id: string) {
      return locked(owner, (client) => purgeDocument(client, "investment", id));
    },
    /** Delete a staged transaction email's Panam-staged raw content; never touch Gmail. */
    async deleteStagedEmail(owner: string, id: string) {
      return locked(owner, (client) => purgeStagedEmail(client, id));
    },

    // ---------------------------------------------------------------------
    // Bulk source deletion (owner-scoped; per-item retry-safe; no partial unsafe).
    // ---------------------------------------------------------------------
    async bulkDeleteSources(owner: string, kind: ImportKind, ids: string[]) {
      const unique = [...new Set(ids)].slice(0, DEFAULT_BATCH_LIMIT);
      const results: Array<{ id: string; ok: boolean; error?: string }> = [];
      for (const id of unique) {
        try {
          if (kind === "statement") await this.deleteStatementSource(owner, id);
          else if (kind === "investment") await this.deleteInvestmentSource(owner, id);
          else await this.deleteStagedEmail(owner, id);
          results.push({ id, ok: true });
        } catch (error) {
          // bounded + retry-safe; per-item isolation; actionable
          results.push({
            id,
            ok: false,
            error: error instanceof HttpError ? error.message : "Deletion failed; retry.",
          });
        }
      }
      return {
        results,
        deleted: results.filter((r) => r.ok).length,
        failed: results.filter((r) => !r.ok).length,
      };
    },

    // ---------------------------------------------------------------------
    // Storage usage (where reliably available).
    // ---------------------------------------------------------------------
    async storageUsage(owner: string) {
      return locked(owner, async (client) => {
        const one = async (sql: string, params: unknown[] = []) =>
          (await client.query<{ b: string }>(sql, params)).rows[0]?.b ?? "0";
        const statementBytes = Number(
          await one(
            "SELECT coalesce(sum(octet_length(source_bytes)),0)::bigint b FROM panam.statement_imports WHERE source_deleted_at IS NULL",
          ),
        );
        const investmentBytes = Number(
          await one(
            "SELECT coalesce(sum(octet_length(source_bytes)),0)::bigint b FROM panam.investment_imports WHERE source_deleted_at IS NULL",
          ),
        );
        const stagedAttachmentBytes = Number(
          await one(
            "SELECT coalesce(sum(octet_length(bytes)),0)::bigint b FROM panam.email_import_attachments",
          ),
        );
        const stagedEmailBodyBytes = Number(
          await one(
            "SELECT coalesce(sum(octet_length(coalesce(body,''))),0)::bigint b FROM panam.email_import_messages",
          ),
        );
        return {
          statementSourceBytes: statementBytes,
          investmentSourceBytes: investmentBytes,
          stagedAttachmentBytes,
          stagedEmailBodyBytes,
          totalBytes:
            statementBytes + investmentBytes + stagedAttachmentBytes + stagedEmailBodyBytes,
          // provider backups NOT included; deleting source does not erase provider-backup copies.
          note: "Panam-stored bytes only; not provider backups.",
        };
      });
    },

    // ---------------------------------------------------------------------
    // Bounded retry-safe cleanup (abandoned uploads, unreferenced attachments,
    // expired authorization). Grace period + dry-run. Not delete temp-unreferenced
    // during active upload. Not delete anything ledger/dedup/credential references.
    // ---------------------------------------------------------------------
    async cleanup(
      owner: string,
      opts: {
        dryRun?: boolean | undefined;
        graceHours?: number | undefined;
        limit?: number | undefined;
      } = {},
    ) {
      const dryRun = opts.dryRun ?? true;
      const graceMs = (opts.graceHours ?? DEFAULT_GRACE_HOURS) * 3600_000;
      const limit = Math.min(opts.limit ?? DEFAULT_BATCH_LIMIT, DEFAULT_BATCH_LIMIT);
      const cutoff = new Date(Date.now() - graceMs);
      return locked(owner, async (client) => {
        // 1. expired unlock proofs (retry-retention window = expires_at + grace; consumed already retry-safe)
        const expiredProofs = (
          await client.query<{ token_id: string }>(
            "SELECT token_id FROM panam.unlock_proofs WHERE expires_at < $1 ORDER BY expires_at LIMIT $2",
            [cutoff, limit],
          )
        ).rows.map((r) => r.token_id);
        // 2. abandoned, unreferenced, not-yet-active source uploads past grace
        const abandonedStatements = await findAbandonedStatement(client, cutoff, limit);
        const abandonedInvestments = await findAbandonedInvestment(client, cutoff, limit);
        // 3. unreferenced staged attachments past grace (not referenced by any active statement/investment)
        const unreferencedAttachments = await findUnreferencedAttachments(client, cutoff, limit);

        const plan = {
          expiredProofs,
          abandonedStatements,
          abandonedInvestments,
          unreferencedAttachments,
        };
        if (dryRun)
          return {
            dryRun: true,
            ...plan,
            removed: { proofs: 0, statements: 0, investments: 0, attachments: 0 },
          };

        const removed = { proofs: 0, statements: 0, investments: 0, attachments: 0 };
        // re-check references under owner lock before deleting (concurrent-import safe; retry-safe; commit metadata first)
        for (const tokenId of expiredProofs.slice(0, limit)) {
          const r = await client.query("DELETE FROM panam.unlock_proofs WHERE token_id=$1", [
            tokenId,
          ]);
          removed.proofs += r.rowCount ?? 0;
        }
        for (const id of abandonedStatements.slice(0, limit)) {
          // only purge if still abandoned + unreferenced now
          const r = await client.query(
            `DELETE FROM panam.statement_imports s WHERE s.id=$1 AND s.source_deleted_at IS NULL AND s.metadata='{}'::jsonb AND s.created_at < $2
             AND NOT EXISTS (SELECT 1 FROM panam.statement_review_lines l WHERE l.statement_id=s.id)
             AND NOT EXISTS (SELECT 1 FROM panam.statement_imports o WHERE o.attachment_id=s.attachment_id AND o.id<>s.id AND o.source_deleted_at IS NULL)
             AND NOT EXISTS (SELECT 1 FROM panam.investment_imports i WHERE i.attachment_id=s.attachment_id AND i.source_deleted_at IS NULL)`,
            [id, cutoff],
          );
          removed.statements += r.rowCount ?? 0;
        }
        for (const id of abandonedInvestments.slice(0, limit)) {
          const r = await client.query(
            `DELETE FROM panam.investment_imports i WHERE i.id=$1 AND i.source_deleted_at IS NULL AND i.metadata='{}'::jsonb AND i.created_at < $2
             AND NOT EXISTS (SELECT 1 FROM panam.investment_review_lines l WHERE l.import_id=i.id)
             AND NOT EXISTS (SELECT 1 FROM panam.statement_imports s WHERE s.attachment_id=i.attachment_id AND s.source_deleted_at IS NULL)
             AND NOT EXISTS (SELECT 1 FROM panam.investment_imports o WHERE o.attachment_id=i.attachment_id AND o.id<>i.id AND o.source_deleted_at IS NULL)`,
            [id, cutoff],
          );
          removed.investments += r.rowCount ?? 0;
        }
        for (const id of unreferencedAttachments.slice(0, limit)) {
          // re-check no active reference under lock; FK-safe
          const r = await client.query(
            `DELETE FROM panam.email_import_attachments a WHERE a.id=$1 AND a.created_at < $2
               AND ${unreferencedAttachment}`,
            [id, cutoff],
          );
          removed.attachments += r.rowCount ?? 0;
        }
        return { dryRun: false, ...plan, removed };
      });
    },
  };
}

// ---- individual purges (retry-safe; transactional; ledger/dedup preserved) ----

/** Preserve parsed facts and provenance locations while removing verbatim PDF excerpts. */
function redactProvenance(
  column: "metadata" | "extracted" | "confirmed",
  key: "fieldProvenance" | "provenance",
) {
  return `CASE WHEN jsonb_typeof(${column}->'${key}')='object' THEN
    jsonb_set(${column}, '{${key}}', coalesce((
      SELECT jsonb_object_agg(key, CASE WHEN jsonb_typeof(value)='object' AND value ? 'sourceText'
        THEN jsonb_set(value, '{sourceText}', 'null'::jsonb) ELSE value END)
      FROM jsonb_each(${column}->'${key}')
    ), '{}'::jsonb))
    ELSE ${column} END`;
}

function redactLine(column: "extracted" | "confirmed", kind: DocumentKind) {
  if (kind === "statement") return `${column}-'sourceText'`;
  const line = redactProvenance(column, "provenance");
  // Investment review schemas expect a string for the line excerpt.
  return `CASE WHEN ${column} ? 'sourceText' THEN jsonb_set((${line}), '{sourceText}', '""'::jsonb)
    ELSE (${line}) END`;
}

async function purgeDocument(client: PoolClient, kind: DocumentKind, id: string) {
  const { table, lines, documentId, provenance } = documents[kind];
  const source = (
    await client.query<{ attachment_id: string | null }>(
      `SELECT attachment_id FROM panam.${table} WHERE id=$1 FOR UPDATE`,
      [id],
    )
  ).rows[0];
  if (!source)
    throw new HttpError(
      404,
      kind === "statement" ? "Statement source not found." : "Investment source not found.",
    );
  await client.query(
    `UPDATE panam.${table} SET source_deleted_at=coalesce(source_deleted_at,clock_timestamp()),
       attachment_id=NULL,source_bytes=NULL,metadata=(${redactProvenance("metadata", provenance)})-'sourceText'-'rejected'
     WHERE id=$1`,
    [id],
  );
  await client.query(
    `UPDATE panam.${lines} SET extracted=${redactLine("extracted", kind)},
       confirmed=${redactLine("confirmed", kind)} WHERE ${documentId}=$1`,
    [id],
  );
  if (source.attachment_id) {
    await client.query(
      `DELETE FROM panam.email_import_attachments a WHERE a.id=$1 AND ${unreferencedAttachment}`,
      [source.attachment_id],
    );
  }
  return { deleted: true };
}

async function purgeStagedEmail(client: PoolClient, id: string) {
  const msg = (
    await client.query("SELECT id FROM panam.email_import_messages WHERE id=$1 FOR UPDATE", [id])
  ).rows[0];
  if (!msg) throw new HttpError(404, "Staged message not found.");
  await client.query(
    `DELETE FROM panam.email_import_attachments a WHERE a.message_id=$1 AND ${unreferencedAttachment}`,
    [id],
  );
  // Keep the staged message identity, parsed review fields and associations. This never calls Gmail.
  await client.query(
    "UPDATE panam.email_import_messages SET body=NULL,body_format=NULL,content_omitted=true WHERE id=$1",
    [id],
  );
  await client.query(
    `UPDATE panam.transaction_email_reviews SET extraction=jsonb_set(extraction, '{description}', 'null'::jsonb)
     WHERE message_id=$1 AND extraction ? 'description'`,
    [id],
  );
  return { deleted: true };
}

// ---- cleanup finders ----

async function findAbandonedStatement(client: PoolClient, cutoff: Date, limit: number) {
  return (
    await client.query<{ id: string }>(
      `SELECT s.id FROM panam.statement_imports s WHERE s.source_deleted_at IS NULL AND s.metadata='{}'::jsonb AND s.created_at < $1
       AND NOT EXISTS (SELECT 1 FROM panam.statement_review_lines l WHERE l.statement_id=s.id)
       AND NOT EXISTS (SELECT 1 FROM panam.statement_imports o WHERE o.attachment_id=s.attachment_id AND o.id<>s.id AND o.source_deleted_at IS NULL AND s.attachment_id IS NOT NULL)
       AND NOT EXISTS (SELECT 1 FROM panam.investment_imports i WHERE i.attachment_id=s.attachment_id AND i.source_deleted_at IS NULL AND s.attachment_id IS NOT NULL)
       ORDER BY s.created_at LIMIT $2`,
      [cutoff, limit],
    )
  ).rows.map((r) => r.id);
}
async function findAbandonedInvestment(client: PoolClient, cutoff: Date, limit: number) {
  return (
    await client.query<{ id: string }>(
      `SELECT i.id FROM panam.investment_imports i WHERE i.source_deleted_at IS NULL AND i.metadata='{}'::jsonb AND i.created_at < $1
       AND NOT EXISTS (SELECT 1 FROM panam.investment_review_lines l WHERE l.import_id=i.id)
       AND NOT EXISTS (SELECT 1 FROM panam.statement_imports s WHERE s.attachment_id=i.attachment_id AND s.source_deleted_at IS NULL AND i.attachment_id IS NOT NULL)
       AND NOT EXISTS (SELECT 1 FROM panam.investment_imports o WHERE o.attachment_id=i.attachment_id AND o.id<>i.id AND o.source_deleted_at IS NULL AND i.attachment_id IS NOT NULL)
       ORDER BY i.created_at LIMIT $2`,
      [cutoff, limit],
    )
  ).rows.map((r) => r.id);
}
async function findUnreferencedAttachments(client: PoolClient, cutoff: Date, limit: number) {
  return (
    await client.query<{ id: string }>(
      `SELECT a.id FROM panam.email_import_attachments a
       WHERE a.created_at < $1 AND ${unreferencedAttachment}
       ORDER BY a.created_at,a.id LIMIT $2`,
      [cutoff, limit],
    )
  ).rows.map((r) => r.id);
}

const bulkInput = z.object({
  kind: z.enum(["statement", "investment", "transaction-email"]),
  ids: z.array(z.uuid()).min(1).max(DEFAULT_BATCH_LIMIT),
});
export const retentionBulkSchema = bulkInput;
