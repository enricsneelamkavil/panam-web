/**
 * B4.3a — investment / demat import backend.
 *
 * Reuses B4.2 staged owner-private attachments, `extractStatementPdf`, PDF
 * password management (`panam.statement_passwords` + `openStatementPassword`),
 * `panam.investments`, atomic `commitWorkspaceCommand`, workspace lock, owner
 * isolation + RLS, idempotency. NOT a parallel investment system.
 *
 * Reviewable candidates only; nothing mutates investments until explicit
 * approval. Valuation approval sets `currentValueMinor` + `lastValuationDate`
 * (existing `applyConfirmedDematValuation` semantic) and is NOT income/expense.
 * A holding snapshot is NOT a purchase; missing purchase history is NOT inferred.
 */
import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";

import { sortedStringify } from "../src/data/backup/json";
import { payloadSchema } from "../src/data/backup/v2";
import { changeSchema, type Change } from "../src/data/cloud/sync";
import type { Investment } from "../src/domain/models/entities";
import { isPaise } from "../src/domain/money";
import {
  extractInvestmentDocument,
  type InvestmentCandidate,
} from "../src/domain/import/investmentDocument";
import {
  requireStagedAttachment,
  restoreDocumentSource,
  retentionService,
} from "./import-retention";
import { HttpError } from "./auth";
import { withOwner } from "./db";
import {
  checkReviewRevision,
  readDocumentReview,
  sourcePositionKey,
  uniqueSources,
  writeReviewMetadata,
} from "./document-review";
import { issuePasswordProof, openStatementPassword } from "./statement-imports";
import { commitWorkspaceCommand } from "./sync";
import {
  decode,
  digest,
  lockWorkspace,
  readBoundedBody,
  receipt,
  workspaceCheckpoint,
} from "./workspace";
import { toLocalDate } from "../src/domain/dates";
import {
  appendValuation,
  makeValuation,
  validateValuation,
  valuationSnapshot,
} from "../src/domain/services/investment-valuation";
import { investmentApprovalSchema, type InvestmentApproval } from "../src/lib/investment-review";
import { investmentSourceProofs, prepareInvestmentOperation } from "./investment-approval";
import { extractStatementPdf } from "./pdf-text";

const uuid = z.uuid();
const maxPdfBytes = 4 * 1024 * 1024;
const maxReviewLines = 2000;
const reviewTable = "investment_imports";
const candidateEvidence = z.record(z.string(), z.json());

const sourceInput = z.object({ messageId: uuid, attachmentId: uuid });

const approveInput = z.object({
  operation: z.literal("approve"),
  id: uuid,
  revision: uuid,
  selected: z.array(uuid).min(1).max(100),
  /** explicit confirmation per requirement; no silent application. */
  confirmed: z.literal(true),
  /** confirmed existing investment mapping per line; keyed by line id. */
  investmentMapping: z.record(uuid, z.string().min(1).max(255)).optional(),
  financialApprovals: z.record(uuid, investmentApprovalSchema).optional(),
});
const decideInput = z.discriminatedUnion("operation", [
  approveInput,
  z.object({
    operation: z.literal("ignore"),
    id: uuid,
    revision: uuid,
    selected: z.array(uuid).min(1).max(maxReviewLines),
  }),
  z.object({ operation: z.literal("delete-source"), id: uuid }),
  z.object({
    operation: z.literal("save"),
    id: uuid,
    revision: uuid,
    /** corrected candidate overrides merged into `confirmed`. */
    lines: z.array(candidateEvidence).max(maxReviewLines).optional(),
  }),
]);

function containsCredentialField(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(containsCredentialField);
  if (!value || typeof value !== "object") return false;
  return Object.entries(value).some(
    ([key, item]) =>
      /password|secret|credential|access.?token/i.test(key) || containsCredentialField(item),
  );
}

export function investmentImports(db: Pool, keys: Record<string, string>, activeKeyId: string) {
  return {
    async source(owner: string, request: Request) {
      const body = await readBoundedBody(request, maxPdfBytes + 64 * 1024);
      let form: FormData;
      try {
        form = await new Request(request.url, {
          method: "POST",
          headers: request.headers,
          body,
        }).formData();
      } catch {
        throw new HttpError(400, "Choose a valid PDF or staged investment attachment.");
      }
      const file = form.get("file");
      const messageId = form.get("messageId");
      const attachmentId = form.get("attachmentId");
      const restoreId = form.get("restoreId");
      if (restoreId !== null && (!(file instanceof File) || !uuid.safeParse(restoreId).success))
        throw new HttpError(400, "Choose the original PDF to restore the review source.");
      let bytes: Buffer,
        name: string,
        sha: string,
        sourceMessage: string | null = null,
        sourceAttachment: string | null = null;
      if (file instanceof File) {
        if (file.type !== "application/pdf" || file.size < 1 || file.size > maxPdfBytes)
          throw new HttpError(413, "Choose a PDF up to 4 MiB.");
        bytes = Buffer.from(await file.arrayBuffer());
        name = file.name.slice(0, 2048).replaceAll("\u0000", "");
        sha = digest(bytes);
      } else {
        const input = sourceInput.safeParse({ messageId, attachmentId });
        if (!input.success) throw new HttpError(400, "Choose a staged investment attachment.");
        const stored = await withOwner(db, owner, async (client) => {
          const row = (
            await client.query<{ filename: string; bytes: Buffer; sha256: string }>(
              "SELECT filename,bytes,sha256 FROM panam.email_import_attachments WHERE id=$1 AND message_id=$2",
              [input.data.attachmentId, input.data.messageId],
            )
          ).rows[0];
          if (!row) throw new HttpError(404, "Investment attachment not found.");
          // staged investment emails (kind='investment') or any staged attachment owned by caller; owner-isolated by RLS.
          return row;
        });
        bytes = stored.bytes;
        name = stored.filename;
        sha = stored.sha256;
        sourceMessage = input.data.messageId;
        sourceAttachment = input.data.attachmentId;
        if (digest(bytes) !== sha)
          throw new HttpError(503, "Investment attachment integrity check failed.");
      }
      if (bytes.length < 8 || !bytes.subarray(0, 5).equals(Buffer.from("%PDF-")))
        throw new HttpError(400, "The selected source is not a valid PDF.");
      return withOwner(db, owner, async (client) => {
        await lockWorkspace(client, owner);
        if (typeof restoreId === "string")
          return restoreDocumentSource(client, owner, "investment", restoreId, sha, bytes);
        const prior = (
          await client.query<{ id: string; source_deleted_at: Date | null }>(
            "SELECT id,source_deleted_at FROM panam.investment_imports WHERE sha256=decode($1,'hex')",
            [sha],
          )
        ).rows[0];
        if (prior)
          return {
            id: prior.id,
            duplicate: true,
            filename: name,
            sourceRemoved: !!prior.source_deleted_at,
          };
        if (sourceAttachment)
          await requireStagedAttachment(client, sourceAttachment, sourceMessage, sha);
        // B5.4b.1 per-owner source-document quota (existing investment upload path; storage only; no investment feature change)
        const { assertStorageQuota } = await import("./storage-quota");
        await assertStorageQuota(client, owner, {
          sourceDocumentBytes: sourceAttachment ? 0 : bytes.length,
        });
        const id = randomUUID();
        await client.query(
          "INSERT INTO panam.investment_imports(owner_id,id,message_id,attachment_id,source_name,source_bytes,sha256) VALUES($1,$2,$3,$4,$5,$6,decode($7,'hex'))",
          [owner, id, sourceMessage, sourceAttachment, name, sourceAttachment ? null : bytes, sha],
        );
        return { id, duplicate: false, filename: name };
      });
    },

    /** Reuse B4.2 PDF password management: unencrypted, supplied, then saved `statement_passwords`. */
    async unlock(owner: string, request: Request) {
      const parsed = z
        .object({
          id: uuid,
          password: z.string().max(256).optional(),
          accountId: z.string().nullable(),
          ruleId: uuid.nullable(),
          institution: z.string().nullable(),
        })
        .safeParse(await request.json().catch(() => null));
      if (!parsed.success) throw new HttpError(400, "Check the investment unlock request.");
      const { id, password, accountId, ruleId, institution } = parsed.data;
      const source = await withOwner(db, owner, async (client) => {
        const row = (
          await client.query<{
            source_bytes: Buffer | null;
            attachment_id: string | null;
            source_deleted_at: Date | null;
            sha256: string;
          }>(
            "SELECT source_bytes,attachment_id,source_deleted_at,encode(sha256,'hex') sha256 FROM panam.investment_imports WHERE id=$1",
            [id],
          )
        ).rows[0];
        if (!row || row.source_deleted_at) throw new HttpError(404, "Investment source not found.");
        const bytes =
          row.source_bytes ??
          (row.attachment_id
            ? (
                await client.query<{ bytes: Buffer }>(
                  "SELECT bytes FROM panam.email_import_attachments WHERE id=$1",
                  [row.attachment_id],
                )
              ).rows[0]?.bytes
            : null);
        if (!bytes) throw new HttpError(404, "Investment source file is unavailable.");
        if (digest(bytes) !== row.sha256)
          throw new HttpError(503, "Investment attachment integrity check failed.");
        return bytes;
      });
      const saved = await withOwner(
        db,
        owner,
        async (client) =>
          (
            await client.query(
              "SELECT * FROM panam.statement_passwords WHERE (account_id IS NULL OR account_id=$1) AND (rule_id IS NULL OR rule_id=$2) AND (institution_key IS NULL OR institution_key=$3) ORDER BY (account_id IS NOT NULL)::int+(rule_id IS NOT NULL)::int+(institution_key IS NOT NULL)::int DESC,updated_at DESC LIMIT 4",
              [accountId, ruleId, instKey(institution)],
            )
          ).rows,
      );
      const unencrypted = await extractStatementPdf(source);
      if (unencrypted.status === "ok")
        return {
          status: "unlocked" as const,
          text: unencrypted.text,
          pageCount: unencrypted.pageCount,
          sourceProofs: investmentSourceProofs(owner, id, unencrypted.text, keys[activeKeyId]!),
        };
      if (unencrypted.status === "malformed") return { status: "malformed" as const };
      const attempts: string[] = [];
      if (password) attempts.push(password);
      for (const row of saved)
        attempts.push(
          openStatementPassword(
            owner,
            { accountId: row.account_id, ruleId: row.rule_id, institutionKey: row.institution_key },
            row,
            keys,
          ),
        );
      if (attempts.length === 0) return { status: "password-required" as const };
      const scope = { accountId, ruleId, institutionKey: instKey(institution) };
      for (const attempt of attempts.slice(0, 5)) {
        const result = await extractStatementPdf(source, attempt || undefined);
        if (result.status === "ok")
          return {
            status: "unlocked" as const,
            text: result.text,
            pageCount: result.pageCount,
            sourceProofs: investmentSourceProofs(owner, id, result.text, keys[activeKeyId]!),
            canRemember: true,
            // B4.3b.1: appropriate unlock proof (document type 'investment'; cannot cross to statements).
            unlockToken: await issuePasswordProof(
              db,
              owner,
              "investment",
              id,
              attempt,
              scope,
              keys[activeKeyId] ?? "",
            ),
          };
        if (result.status === "malformed") return { status: "malformed" as const };
      }
      return {
        status: password ? ("incorrect-password" as const) : ("password-required" as const),
      };
    },

    /** Persist corrected extraction; never stores credentials; never auto-applies. */
    async extract(owner: string, request: Request) {
      const input = z
        .object({
          id: uuid,
          revision: uuid,
          metadata: candidateEvidence.optional(),
          candidates: z.array(candidateEvidence).max(maxReviewLines).optional(),
        })
        .safeParse(await request.json().catch(() => null));
      if (!input.success) throw new HttpError(400, "Check extracted investment data.");
      if (containsCredentialField(input.data))
        throw new HttpError(
          400,
          "Credential values cannot be stored with investment extraction data.",
        );
      const { id, revision, candidates, metadata } = input.data;
      return withOwner(db, owner, async (client) => {
        await lockWorkspace(client, owner);
        const review = await readDocumentReview(client, reviewTable, id);
        if (review.source_deleted_at) throw new HttpError(404, "Investment source not found.");
        checkReviewRevision(review.revision, revision, "Investment");
        await requireUnappliedReview(client, id);
        if (candidates) await replaceExtraction(client, owner, id, candidates);
        const nextRevision = await writeReviewMetadata(
          client,
          reviewTable,
          id,
          metadata ?? review.metadata,
        );
        return { saved: true, revision: nextRevision };
      });
    },

    /** Read extraction text -> conservative domain candidates -> persist (no mutation of investments). */
    async parseAndStore(
      owner: string,
      id: string,
      text: string,
      investmentRows: readonly Investment[] = [],
    ) {
      const { revision } = await withOwner(db, owner, (client) =>
        readDocumentReview(client, reviewTable, id),
      );
      const extraction = extractInvestmentDocument(text, investmentRows);
      return this.extract(
        owner,
        new Request("https://internal", {
          method: "POST",
          body: JSON.stringify({
            id,
            revision,
            metadata: { ...extraction, candidates: undefined },
            candidates: extraction.candidates,
          }),
        }),
      ).then(() => extraction);
    },

    async list(owner: string, offset: number) {
      return withOwner(db, owner, async (client) => {
        const imports = await client.query(
          "SELECT id,source_name AS \"sourceName\",encode(sha256,'hex') AS sha256,metadata-'reviewRevision' AS metadata,coalesce(metadata->>'reviewRevision',id::text) AS revision,source_deleted_at AS \"sourceDeletedAt\",created_at AS \"createdAt\" FROM panam.investment_imports ORDER BY created_at DESC LIMIT 20 OFFSET $1",
          [offset],
        );
        const ids = imports.rows.map((r) => r.id);
        const lines = ids.length
          ? (
              await client.query(
                'SELECT id,import_id AS "importId",ordinal,kind,fingerprint,extracted,confirmed,investment_id AS "investmentId",transaction_id AS "transactionId",decision FROM panam.investment_review_lines WHERE import_id=ANY($1::uuid[]) ORDER BY ordinal',
                [ids],
              )
            ).rows
          : [];
        return {
          imports: imports.rows.map((item) => ({
            ...item,
            lines: lines.filter((l) => l.importId === item.id),
          })),
        };
      });
    },

    async decide(owner: string, request: Request) {
      const parsed = decideInput.safeParse(await request.json().catch(() => null));
      if (!parsed.success) throw new HttpError(400, "Check investment review changes.");
      const input = parsed.data;
      if (containsCredentialField(input))
        throw new HttpError(400, "Credential values cannot be stored with investment review data.");

      if (input.operation === "delete-source")
        return retentionService(db).deleteInvestmentSource(owner, input.id);
      if (input.operation !== "approve")
        return withOwner(db, owner, async (client) => {
          await lockWorkspace(client, owner);
          const review = await readDocumentReview(client, reviewTable, input.id);
          checkReviewRevision(review.revision, input.revision, "Investment");
          if (input.operation === "ignore") {
            const selected = [...new Set(input.selected)];
            const owned = await client.query(
              "SELECT id FROM panam.investment_review_lines WHERE import_id=$1 AND id=ANY($2::uuid[])",
              [input.id, selected],
            );
            if (owned.rowCount !== selected.length)
              throw new HttpError(404, "Some investment candidates were not found.");
            const updated = await client.query(
              "UPDATE panam.investment_review_lines SET decision='ignored' WHERE import_id=$1 AND id=ANY($2::uuid[]) AND decision IS NULL AND transaction_id IS NULL",
              [input.id, selected],
            );
            const revision = updated.rowCount
              ? await writeReviewMetadata(client, reviewTable, input.id, review.metadata)
              : review.revision;
            return { ignored: updated.rowCount, revision };
          }
          await requireUnappliedReview(client, input.id);
          if (review.source_deleted_at)
            throw new HttpError(409, "Restore the source before editing investment evidence.");
          // Apply corrections against the displayed order only at its exact revision.
          let updated = 0;
          for (const [ordinal, line] of (input.lines ?? []).entries()) {
            const result = await client.query(
              "UPDATE panam.investment_review_lines SET confirmed=$3 WHERE import_id=$1 AND ordinal=$2 AND decision IS NULL",
              [input.id, ordinal, line],
            );
            updated += result.rowCount ?? 0;
          }
          const revision = updated
            ? await writeReviewMetadata(client, reviewTable, input.id, review.metadata)
            : review.revision;
          return { saved: true, revision };
        });

      // approve (explicit confirmation; no silent application; not parallel)
      const outcomes: Array<{
        id: string;
        status: "applied" | "failed";
        investmentId?: string;
        message?: string;
      }> = [];
      for (const lineId of input.selected) {
        try {
          outcomes.push(
            await withOwner(db, owner, async (client) =>
              approveLine(
                client,
                owner,
                input.id,
                lineId,
                input.revision,
                input.investmentMapping?.[lineId],
                input.financialApprovals?.[lineId],
                keys,
              ),
            ),
          );
        } catch (error) {
          outcomes.push({
            id: lineId,
            status: "failed",
            message:
              error instanceof HttpError
                ? error.message
                : "Could not apply this investment candidate. Refresh and retry.",
          });
        }
      }
      return { outcomes };
    },
  };
}

async function requireUnappliedReview(client: PoolClient, id: string) {
  const committed = await client.query(
    "SELECT 1 FROM panam.investment_review_lines WHERE import_id=$1 AND (decision='applied' OR transaction_id IS NOT NULL) LIMIT 1",
    [id],
  );
  if (committed.rowCount)
    throw new HttpError(
      409,
      "Applied investment reviews are locked to preserve their links and valuation evidence.",
    );
}

/** Keep exact overlap evidence available after the source text is redacted. */
function financialLineFingerprint(source: Record<string, unknown>) {
  return digest(sortedStringify([
    "investment-financial-line", source.kind, source.sourceText, source.accountMasked ?? null,
  ]));
}

/** Called under the workspace lock after checking the source, revision and applied lines. */
async function replaceExtraction(
  client: PoolClient,
  owner: string,
  id: string,
  candidates: readonly z.infer<typeof candidateEvidence>[],
) {
  const { rows: previous } = await client.query<{
    id: string;
    ordinal: number;
    extracted: Record<string, unknown>;
    preserve: boolean;
  }>(
    `SELECT id,ordinal,extracted,
       (decision IS NOT NULL OR confirmed IS NOT NULL OR investment_id IS NOT NULL) AS preserve
     FROM panam.investment_review_lines WHERE import_id=$1 ORDER BY ordinal`,
    [id],
  );
  const bySource = uniqueSources(previous, (row) => sourcePositionKey(row.extracted));
  const uniqueIncoming = uniqueSources(candidates, sourcePositionKey);
  const seen = new Set<string>();
  const seenLocations = new Set<string>();
  const retained = new Set<string>();
  const next = [];
  for (const candidate of candidates) {
    const financial = candidate.kind === "investment-transaction" || candidate.kind === "cash-flow-event";
    const fingerprint = financial
      ? financialLineFingerprint(candidate)
      : digest(JSON.stringify([
          candidate.kind ?? null,
          candidate.securityName ?? null,
          candidate.isin ?? null,
          candidate.date ?? candidate.valuationDate ?? null,
          candidate.quantity ?? null,
        ]));
    const key = sourcePositionKey(candidate);
    if (financial ? key && seenLocations.has(key) : seen.has(fingerprint)) continue;
    if (key) seenLocations.add(key);
    seen.add(fingerprint);
    const existing = key && uniqueIncoming.get(key) ? bySource.get(key) : null;
    if (existing) retained.add(existing.id);
    next.push({ existing, candidate, fingerprint });
  }

  const absent = previous.filter((row) => !retained.has(row.id));
  const preserved = absent.filter((row) => row.preserve);
  const removed = absent.filter((row) => !row.preserve);
  if (next.length + preserved.length > maxReviewLines)
    throw new HttpError(
      409,
      "This extraction would exceed the review limit while retaining saved lines.",
    );
  if (removed.length)
    await client.query(
      "DELETE FROM panam.investment_review_lines WHERE import_id=$1 AND id=ANY($2::uuid[])",
      [id, removed.map((row) => row.id)],
    );
  if (retained.size || preserved.length) {
    const offset = (previous.at(-1)?.ordinal ?? 0) + next.length + preserved.length + 1;
    await client.query(
      "UPDATE panam.investment_review_lines SET ordinal=ordinal+$2 WHERE import_id=$1",
      [id, offset],
    );
  }
  for (const [ordinal, { existing, candidate, fingerprint }] of next.entries()) {
    const kind = normalizeKind(candidate.kind);
    if (existing?.preserve) {
      await client.query("UPDATE panam.investment_review_lines SET ordinal=$2 WHERE id=$1", [
        existing.id,
        ordinal,
      ]);
    } else if (existing) {
      await client.query(
        "UPDATE panam.investment_review_lines SET ordinal=$2,kind=$3,fingerprint=$4,extracted=$5 WHERE id=$1",
        [existing.id, ordinal, kind, fingerprint, candidate],
      );
    } else {
      await client.query(
        "INSERT INTO panam.investment_review_lines(owner_id,import_id,ordinal,kind,fingerprint,extracted) VALUES($1,$2,$3,$4,$5,$6)",
        [owner, id, ordinal, kind, fingerprint, candidate],
      );
    }
  }
  for (const [index, row] of preserved.entries())
    await client.query("UPDATE panam.investment_review_lines SET ordinal=$2 WHERE id=$1", [
      row.id,
      next.length + index,
    ]);
}

function normalizeKind(kind: unknown): string {
  return kind === "investment-transaction" ||
    kind === "valuation-update" ||
    kind === "cash-flow-event" ||
    kind === "holding-snapshot"
    ? kind
    : "holding-snapshot";
}
function instKey(value: string | null) {
  return (
    value
      ?.trim()
      .toLowerCase()
      .replace(/[^a-z0-9.-]/g, "")
      .slice(0, 100) || null
  );
}

async function approveLine(
  client: PoolClient,
  owner: string,
  importId: string,
  lineId: string,
  revision: string,
  mappedInvestmentId: string | undefined,
  financialApproval: InvestmentApproval | undefined,
  keys: Record<string, string>,
) {
  await lockWorkspace(client, owner);
  const row = (
    await client.query<{
      id: string;
      kind: string;
      extracted: Record<string, unknown>;
      confirmed: Record<string, unknown> | null;
      decision: string | null;
      investment_id: string | null;
      transaction_id: string | null;
    }>(
      "SELECT id,kind,extracted,confirmed,decision,investment_id,transaction_id FROM panam.investment_review_lines WHERE import_id=$1 AND id=$2 FOR UPDATE",
      [importId, lineId],
    )
  ).rows[0];
  if (!row) throw new HttpError(404, "Investment candidate not found.");
  const hash = digest(sortedStringify([
    "investment-approval", owner, importId, lineId, revision, mappedInvestmentId, financialApproval,
    financialApproval ? row.extracted.sourceProof : row.confirmed ?? row.extracted,
  ]));
  const prior = (
    await client.query<{ hash: string }>(
      "SELECT encode(request_sha256,'hex') AS hash FROM panam.command_receipts WHERE owner_id=$1 AND id=$2",
      [owner, lineId],
    )
  ).rows[0];
  if (row.decision === "applied" && row.investment_id) {
    if ((prior && prior.hash !== hash) ||
        (mappedInvestmentId !== undefined && mappedInvestmentId !== row.investment_id) ||
        (!prior && financialApproval !== undefined))
      throw new HttpError(409, "This approval ID was already used for a different operation.");
    return { id: lineId, status: "applied" as const, investmentId: row.investment_id };
  }
  if (prior) throw new HttpError(409, "This approval ID is already in use.");
  if (row.decision === "applied" || row.transaction_id)
    throw new HttpError(409, "This candidate already has a committed financial decision.");
  if (row.decision) throw new HttpError(409, "This candidate was ignored and cannot be applied.");
  const review = await readDocumentReview(client, reviewTable, importId);
  checkReviewRevision(review.revision, revision, "Investment");
  if (review.source_deleted_at)
    throw new HttpError(409, "Restore the source before approving pending investment evidence.");

  const cand = (row.confirmed ?? row.extracted) as InvestmentCandidate & Record<string, unknown>;
  const kind = row.kind;

  const investmentId =
    mappedInvestmentId ?? row.investment_id ?? (await reliableMatch(client, cand));
  if (!investmentId)
    throw new HttpError(422, "Confirm an existing investment mapping (no silent match).");
  // ambiguous identifiers cannot auto-apply
  if (cand.ambiguousMatch && !mappedInvestmentId && !row.investment_id)
    throw new HttpError(
      409,
      "Ambiguous security match; confirm an existing investment explicitly.",
    );

  if (kind === "investment-transaction" || kind === "cash-flow-event") {
    if (!financialApproval || !mappedInvestmentId)
      throw new HttpError(422, "Confirm the financial operation and choose its holding explicitly.");
    const financialFingerprint = financialLineFingerprint(row.extracted);
    const overlap = await client.query(
      `SELECT 1 FROM panam.investment_review_lines
       WHERE owner_id=$1 AND investment_id=$2 AND decision='applied'
         AND (fingerprint=$3 OR (extracted->>'sourceText'=$4
           AND extracted->>'accountMasked' IS NOT DISTINCT FROM $5)) LIMIT 1`,
      [owner, investmentId, financialFingerprint,
        row.extracted.sourceText, row.extracted.accountMasked ?? null],
    );
    if (overlap.rowCount)
      throw new HttpError(409, "Matching source evidence has already been approved for this holding.");
    const { changes, transactionId } = await prepareInvestmentOperation({
      client, owner, importId, lineId, extracted: row.extracted,
      approval: financialApproval, investmentId, keys,
    });
    return publishApproval(client, owner, importId, lineId, investmentId, hash, changes, {
      ...row.extracted, financialApproval,
    }, transactionId, financialFingerprint);
  }
  if (financialApproval)
    throw new HttpError(422, "This source line is eligible only for valuation review.");

  // Only valuation updates / holding snapshots with explicit market value apply in B4.3a.
  // Investment transactions + cash-flow events are handled above; nothing here
  // infers a purchase history or fabricates cash flow.
  const marketValue = pickMoney(cand.marketValueMinor);
  if (marketValue === null)
    throw new HttpError(422, "No explicit market value to apply; cannot fabricate valuation.");

  const investmentRow = (
    await client.query<{ row: Record<string, unknown> }>(
      "SELECT to_jsonb(i) AS row FROM panam.investments i WHERE i.id=$1 AND i.deleted_at_ms IS NULL",
      [investmentId],
    )
  ).rows[0];
  const investment = investmentRow
    ? payloadSchema.shape.investments.element.safeParse(decode(investmentRow.row))
    : null;
  if (!investment?.success) throw new HttpError(422, "Choose an existing investment.");

  const valuationDate =
    pickDate(cand.valuationDate) ??
    pickDate(cand.date) ??
    pickDate(cand.periodEnd) ??
    pickDate(review.metadata?.valuationDate);
  if (!isPaise(marketValue) || marketValue < 0)
    throw new HttpError(422, "Invalid valuation amount.");

  // When a reliable valuation date is available, route through the shared
  // historical-valuation contract (MD08): append the confirmed observation to
  // the holding's evidence and re-derive currentValueMinor/lastValuationDate
  // from the latest eligible confirmed valuation (chronological precedence),
  // never overwriting by import order and never fabricating a date. Without a
  // reliable date, preserve the legacy direct-write behavior rather than
  // inventing one (no history entry can be dated).
  let updatedInput: Record<string, unknown>;
  if (valuationDate) {
    const validated = validateValuation({
      marketValueMinor: marketValue,
      valuationDate,
    });
    if (!validated.ok) throw new HttpError(422, validated.reason);

    const now = Date.now();
    const today = toLocalDate(now);
    const entry = makeValuation({
      id: lineId,
      /** Provenance reference for this confirmed observation (the import). */
      source: importId,
      valuationDate: validated.valuationDate,
      marketValueMinor: validated.marketValueMinor,
      confirmed: true,
      createdAt: now,
    });
    const { investment: withHistory } = appendValuation(investment.data as Investment, entry);
    const snapshot = valuationSnapshot(withHistory, today);
    updatedInput = {
      ...withHistory,
      currentValueMinor: snapshot.currentValueMinor,
      lastValuationDate: snapshot.lastValuationDate,
    };
  } else {
    // No reliable valuation date: preserve legacy direct-write behavior rather
    // than fabricate a date (no dated history entry can be created). Undated
    // evidence must never silently supersede a known dated confirmed valuation,
    // so a holding whose value is dated (snapshot date or confirmed history)
    // rejects the approval until the review carries a reliable date; a purely
    // legacy undated holding keeps the existing direct-write behavior.
    const holding = investment.data as Investment;
    const hasDatedValuation =
      holding.lastValuationDate !== undefined ||
      (holding.valuations ?? []).some((v) => v.confirmed);
    if (hasDatedValuation)
      throw new HttpError(
        422,
        "This candidate has no reliable valuation date; correct the valuation date in review before approving — undated evidence cannot supersede a dated confirmed valuation.",
      );
    updatedInput = { ...investment.data, currentValueMinor: marketValue };
  }
  const updated = payloadSchema.shape.investments.element.parse(updatedInput);

  return publishApproval(client, owner, importId, lineId, investmentId, hash, [
    changeSchema.parse({ store: "investments", id: investmentId, row: updated }),
  ], cand);
}

/** The caller owns the workspace lock and transaction. A failed line write also rolls back sync. */
async function publishApproval(
  client: PoolClient,
  owner: string,
  importId: string,
  lineId: string,
  investmentId: string,
  hash: string,
  changes: Change[],
  evidence: Record<string, unknown>,
  transactionId?: string,
  financialFingerprint?: string,
) {
  const initial = await receipt(client);
  if (!initial) throw new HttpError(409, "Set up the cloud workspace before applying imports.");
  const checkpoint = await workspaceCheckpoint(client, initial.id);
  await commitWorkspaceCommand(
    client, owner, checkpoint, lineId, hash, changes, Buffer.byteLength(JSON.stringify(changes)),
  );
  const result = await client.query(
    `UPDATE panam.investment_review_lines
     SET decision='applied',investment_id=$4,confirmed=$5,transaction_id=$6,fingerprint=coalesce($7,fingerprint)
     WHERE owner_id=$1 AND import_id=$2 AND id=$3 AND decision IS NULL AND transaction_id IS NULL`,
    [owner, importId, lineId, investmentId, evidence, transactionId ?? null, financialFingerprint ?? null],
  );
  if (result.rowCount !== 1)
    throw new HttpError(409, "The investment line changed during approval.");
  return { id: lineId, status: "applied" as const, investmentId };
}

function pickMoney(v: unknown): number | null {
  if (
    v &&
    typeof v === "object" &&
    "minor" in (v as object) &&
    typeof (v as { minor: unknown }).minor === "number"
  )
    return (v as { minor: number }).minor;
  if (typeof v === "number" && Number.isSafeInteger(v)) return v;
  return null;
}
function pickDate(v: unknown): string | null {
  return typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null;
}

async function reliableMatch(
  client: PoolClient,
  cand: Record<string, unknown>,
): Promise<string | null> {
  // reliable identifier match: confirmed name exact / upstoxHoldingName; ISIN in name; no silent ambiguous merge.
  const name = typeof cand.securityName === "string" ? cand.securityName.trim() : "";
  const isin = typeof cand.isin === "string" ? cand.isin : null;
  if (!name && !isin) return null;
  const rows = (
    await client.query<{ id: string; name: string; upstox_holding_name: string | null }>(
      "SELECT id,name,upstox_holding_name FROM panam.investments WHERE deleted_at_ms IS NULL",
    )
  ).rows;
  const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
  const exact = rows.filter(
    (r) =>
      norm(r.name) === norm(name) ||
      (r.upstox_holding_name && norm(r.upstox_holding_name) === norm(name)),
  );
  if (exact.length === 1) return exact[0]!.id;
  if (isin) {
    const byIsin = rows.filter(
      (r) =>
        norm(r.name).includes(isin.toLowerCase()) ||
        norm(r.upstox_holding_name ?? "").includes(isin.toLowerCase()),
    );
    if (byIsin.length === 1) return byIsin[0]!.id;
  }
  return null; // ambiguous / unmatched -> require explicit confirmation
}
