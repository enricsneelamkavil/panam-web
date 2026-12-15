import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";

import { diffDays, startOfLocalDayInstant } from "../src/domain/dates";
import { DATE_TOLERANCE_DAYS } from "../src/domain/import/statementReconciler";
import type {
  Account,
  FinancialImportEvidence,
  Transaction,
  TransactionType,
} from "../src/domain/models/entities";
import { isPaise } from "../src/domain/money";
import { applyTransaction } from "../src/domain/services/balance";
import { isPaymentMethodCompatible, PAYMENT_METHODS } from "../src/domain/services/payment-method";
import { payloadSchema } from "../src/data/backup/v2";
import type { UnlockResult } from "../src/lib/statement-review";
import type { Change } from "../src/data/cloud/sync";
import { sortedStringify } from "../src/data/backup/json";
import {
  duplicateDecisionSchema,
  type DuplicateDecision,
} from "../src/lib/import-duplicate-review";
import {
  requireStagedAttachment,
  restoreDocumentSource,
  retentionService,
} from "./import-retention";
import { statementLedgerReconciliation } from "../src/domain/import/statementLedgerReconciliation";
import { HttpError } from "./auth";
import { withOwner } from "./db";
import {
  checkReviewRevision,
  readDocumentReview,
  sourcePositionKey,
  uniqueSources,
  writeReviewMetadata,
} from "./document-review";
import {
  statementPasswordAad,
  openVaultCredential,
  sealVaultCredential,
} from "./vault-credentials";
import {
  checkImportApprovalReceipt,
  commitImportEvidenceLink,
  commitWorkspaceCommand,
} from "./sync";
import {
  checkApprovalRetry,
  findLedgerMatches,
  ledgerMatchLinkable,
  networkReferenceMatches,
  requiresSpecializedWorkflow,
  resolveDuplicateDecision,
} from "./reconciliation";
import {
  decode,
  digest,
  lockWorkspace,
  readBoundedBody,
  receipt,
  workspaceCheckpoint,
} from "./workspace";
import { extractStatementPdf } from "./pdf-text";
import {
  maxReviewLines,
  persistStatementClassification,
  readSourceReview,
  readStatementSource,
  requireLegacyStatement,
  statementReferenceHash,
  writeSourceReview,
} from "./statement-sections";

const uuid = z.uuid();
const maxPdfBytes = 4 * 1024 * 1024;
const statementFacts = z
  .object({
    institution: z.string().nullable(),
    accountLastFour: z
      .string()
      .regex(/^\d{4}$/)
      .nullable(),
    statementDate: z.iso.date().nullable(),
    periodStart: z.iso.date().nullable(),
    periodEnd: z.iso.date().nullable(),
    openingBalance: z.int().nullable(),
    closingBalance: z.int().nullable(),
    totalDue: z.int().nullable(),
    minimumDue: z.int().nullable(),
    dueDate: z.iso.date().nullable(),
    creditLimit: z.int().nullable(),
    availableCredit: z.int().nullable(),
    rewardPoints: z.int().nullable(),
    emiSummary: z.string().max(500).nullable(),
    currency: z.string().nullable(),
  })
  .passthrough();
const statementLine = z
  .object({
    amountMinor: z.int().positive(),
    isCredit: z.boolean(),
    localDate: z.iso.date(),
    description: z.string().max(500),
    lastFourDigits: z
      .string()
      .regex(/^\d{4}$/)
      .optional(),
    sourceText: z.string().max(5000).optional(),
    sourceLine: z.int().positive().optional(),
  })
  .passthrough();
const fieldEvidence = z.object({
  origin: z.enum(["extracted", "inferred", "user-confirmed", "unavailable"]),
  sourceText: z.string().max(5000).nullable(),
  sourceLine: z.int().positive().nullable(),
});
const fieldProvenance = z.record(z.string().max(100), fieldEvidence);
const statementDraft = statementLine.extend({
  type: z.enum(["income", "expense", "refund", "interest", "dividend", "taxAndFee"]),
  accountId: z.string().min(1).max(512),
  categoryId: z.string().min(1).max(512),
  paymentMethod: z.enum(PAYMENT_METHODS).nullable(),
});
const reviewLineInput = statementLine.extend({ sourceLineId: uuid.optional() });
const sectionReviewKey = {
  id: uuid,
  sectionId: z
    .string()
    .regex(/^section-[1-9]\d*$/)
    .max(20),
  revision: uuid,
  targetAccountId: z.string().min(1).max(512),
};
const sectionRowDraft = statementDraft
  .pick({ type: true, categoryId: true, paymentMethod: true })
  .extend({ lineId: uuid })
  .strict();
const sectionInput = z.discriminatedUnion("operation", [
  z.strictObject({
    operation: z.literal("section-save"),
    ...sectionReviewKey,
    rows: z.array(sectionRowDraft).max(maxReviewLines),
  }),
  z.strictObject({
    operation: z.literal("section-matches"),
    ...sectionReviewKey,
    lineId: uuid,
  }),
  z.strictObject({
    operation: z.literal("section-ignore"),
    ...sectionReviewKey,
    selected: z.array(uuid).min(1).max(maxReviewLines),
  }),
  z.strictObject({
    operation: z.literal("section-approve"),
    ...sectionReviewKey,
    selected: z.array(uuid).min(1).max(maxReviewLines),
    duplicateDecisions: z.record(uuid, duplicateDecisionSchema).optional(),
  }),
]);

/** Read-only statement-to-ledger reconciliation request; no mutation. */
const reconcileInput = z.strictObject({
  statementId: uuid,
  sectionId: z
    .string()
    .regex(/^section-[1-9]\d*$/)
    .max(20),
});

const reviewInput = z.discriminatedUnion("operation", [
  z.object({
    operation: z.literal("save"),
    id: uuid,
    revision: uuid,
    facts: statementFacts,
    fieldProvenance: fieldProvenance.optional(),
    confirmedFields: z.array(z.string().max(100)).max(100).optional(),
    lines: z.array(reviewLineInput).max(maxReviewLines),
  }),
  z.object({
    operation: z.literal("approve"),
    id: uuid,
    revision: uuid,
    selected: z.array(uuid).min(1).max(100),
    duplicateDecisions: z.record(uuid, duplicateDecisionSchema).optional(),
  }),
  z.object({ operation: z.literal("matches"), id: uuid, revision: uuid, lineId: uuid }),
  z.object({
    operation: z.literal("ignore"),
    id: uuid,
    revision: uuid,
    selected: z.array(uuid).min(1).max(maxReviewLines),
  }),
  z.object({ operation: z.literal("delete-source"), id: uuid }),
]);

type ReviewLineInput = z.infer<typeof reviewLineInput>;

/** Caller owns the workspace lock and has checked the document revision. */
async function rewriteReviewLines(
  client: PoolClient,
  owner: string,
  id: string,
  incoming: readonly ReviewLineInput[],
  confirmed: boolean,
) {
  const { rows: previous } = await client.query<{
    id: string;
    ordinal: number;
    extracted: ReviewLineInput;
    decision: "imported" | "ignored" | null;
    has_confirmed: boolean;
  }>(
    "SELECT id,ordinal,extracted,decision,confirmed IS NOT NULL AS has_confirmed FROM panam.statement_review_lines WHERE statement_id=$1 ORDER BY ordinal",
    [id],
  );
  if (previous.some((row) => row.decision === "imported"))
    throw new HttpError(409, "Imported statement lines are locked to preserve their ledger links.");

  const byId = new Map(previous.map((row) => [row.id, row]));
  const bySource = uniqueSources(previous, (row) => sourcePositionKey(row.extracted));
  const uniqueIncoming = uniqueSources(incoming, sourcePositionKey);
  const explicit = new Set<string>();
  if (confirmed) {
    for (const line of incoming) {
      if (!line.sourceLineId) continue;
      if (!byId.has(line.sourceLineId) || explicit.has(line.sourceLineId))
        throw new HttpError(409, "Statement review lines changed. Refresh and review them again.");
      explicit.add(line.sourceLineId);
    }
  }
  const retained = new Set<string>();
  const next = incoming.map((line) => {
    const { sourceLineId, ...evidence } = line;
    const key = sourcePositionKey(line);
    const sameSource = key && uniqueIncoming.get(key) ? bySource.get(key) : null;
    const existing =
      confirmed && sourceLineId
        ? byId.get(sourceLineId)
        : sameSource && !explicit.has(sameSource.id)
          ? sameSource
          : null;
    if (existing) retained.add(existing.id);
    return { existing, evidence };
  });

  const absent = previous.filter((row) => !retained.has(row.id));
  const keep = (row: (typeof previous)[number]) =>
    row.decision === "ignored" || (!confirmed && row.has_confirmed);
  const preserved = absent.filter(keep);
  const removed = absent.filter((row) => !keep(row));
  if (next.length + preserved.length > maxReviewLines)
    throw new HttpError(
      409,
      "This extraction would exceed the review limit while retaining saved lines.",
    );
  if (removed.length)
    await client.query(
      "DELETE FROM panam.statement_review_lines WHERE statement_id=$1 AND id=ANY($2::uuid[]) AND decision IS NULL",
      [id, removed.map((row) => row.id)],
    );
  if (retained.size || preserved.length) {
    // Move surviving ordinals out of the way of the new source order.
    const offset = (previous.at(-1)?.ordinal ?? 0) + incoming.length + preserved.length + 1;
    await client.query(
      "UPDATE panam.statement_review_lines SET ordinal=ordinal+$2 WHERE statement_id=$1",
      [id, offset],
    );
  }
  for (const [ordinal, { existing, evidence }] of next.entries()) {
    if (existing) {
      if (!confirmed && !existing.decision) {
        await client.query(
          "UPDATE panam.statement_review_lines SET ordinal=$2, extracted=$3, fingerprint=$4 WHERE id=$1",
          [existing.id, ordinal, evidence, digest(JSON.stringify(evidence))],
        );
        continue;
      }
      await client.query(
        "UPDATE panam.statement_review_lines SET ordinal=$2, confirmed=CASE WHEN $3::boolean AND decision IS NULL THEN $4::jsonb ELSE confirmed END WHERE id=$1",
        [existing.id, ordinal, confirmed, evidence],
      );
    } else {
      await client.query(
        "INSERT INTO panam.statement_review_lines(owner_id,statement_id,ordinal,fingerprint,extracted,confirmed) VALUES($1,$2,$3,$4,$5,$6)",
        [
          owner,
          id,
          ordinal,
          digest(JSON.stringify(evidence)),
          evidence,
          confirmed ? evidence : null,
        ],
      );
    }
  }
  for (const [index, row] of preserved.entries())
    await client.query("UPDATE panam.statement_review_lines SET ordinal=$2 WHERE id=$1", [
      row.id,
      incoming.length + index,
    ]);
}
const passwordInput = z.discriminatedUnion("operation", [
  z.object({
    operation: z.literal("save"),
    id: uuid.optional(),
    statementId: uuid,
    documentType: z.enum(["statement", "investment"]).default("statement"),
    unlockToken: z.string().min(1).max(2048),
    confirmedUnlocked: z.literal(true),
    accountId: z.string().max(512).nullable(),
    ruleId: uuid.nullable(),
    institutionKey: z.string().max(100).nullable(),
    password: z.string().min(1).max(256),
  }),
  z.object({ operation: z.literal("delete"), id: uuid }),
]);
function containsCredentialField(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(containsCredentialField);
  if (!value || typeof value !== "object") return false;
  return Object.entries(value).some(
    ([key, item]) =>
      /password|secret|credential|access.?token/i.test(key) || containsCredentialField(item),
  );
}
export const institutionKey = (value: string | null) =>
  value
    ?.trim()
    .toLowerCase()
    .replace(/[^a-z0-9.-]/g, "")
    .slice(0, 100) || null;

export function sealStatementPassword(
  owner: string,
  scope: { accountId: string | null; ruleId: string | null; institutionKey: string | null },
  password: string,
  keyId: string,
  keyValue: string,
) {
  return sealVaultCredential(
    password,
    keyId,
    { [keyId]: keyValue },
    statementPasswordAad(owner, scope),
  );
}

export function openStatementPassword(
  owner: string,
  scope: { accountId: string | null; ruleId: string | null; institutionKey: string | null },
  record: { key_id: string; nonce: Buffer; tag: Buffer; ciphertext: Buffer },
  keys: Record<string, string>,
) {
  try {
    const bytes = openVaultCredential(record, keys, statementPasswordAad(owner, scope));
    try {
      return bytes.toString("utf8");
    } finally {
      bytes.fill(0);
    }
  } catch {
    throw new HttpError(
      422,
      "A saved statement password is no longer usable. Replace or delete it.",
    );
  }
}

/** B4.3b.1: unlock-proof document type; proofs cannot cross document types. */
export type PdfDocumentType = "statement" | "investment";
/** B4.3b.1: applicable scope bound into the proof. */
export type UnlockScope = {
  accountId: string | null;
  ruleId: string | null;
  institutionKey: string | null;
};
export const emptyScope: UnlockScope = { accountId: null, ruleId: null, institutionKey: null };
const normScope = (s: Partial<UnlockScope> | null | undefined): UnlockScope => ({
  accountId: s?.accountId ?? null,
  ruleId: s?.ruleId ?? null,
  institutionKey: s?.institutionKey ? institutionKey(s.institutionKey) : null,
});
export const normalizeUnlockScope = normScope;

const passwordHashOf = (password: string, key: string) =>
  createHmac("sha256", key).update(password).digest("hex");

function passwordProof(
  owner: string,
  documentType: PdfDocumentType,
  documentId: string,
  password: string,
  scope: UnlockScope,
  key: string,
  tokenId: string,
  expiresAt: number,
) {
  const payload = Buffer.from(
    JSON.stringify({
      owner,
      documentType,
      documentId,
      // keep legacy field name for proof payload readers; bound to same value
      statementId: documentId,
      scope: normScope(scope),
      passwordHash: passwordHashOf(password, key),
      tokenId,
      expiresAt,
    }),
  ).toString("base64url");
  const signature = createHmac("sha256", key).update(payload).digest("base64url");
  return `${payload}.${signature}`;
}

/** Pure HMAC verification (signature + expiry + owner + type + id + password + scope). */
function verifyPasswordProof(
  token: string,
  owner: string,
  documentType: PdfDocumentType,
  documentId: string,
  password: string,
  scope: UnlockScope,
  key: string,
) {
  try {
    const [payload, signature] = token.split(".");
    if (!payload || !signature) return false;
    const expected = createHmac("sha256", key).update(payload).digest();
    const actual = Buffer.from(signature, "base64url");
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return false;
    const value = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
      owner: string;
      documentType?: string;
      documentId?: string;
      statementId?: string;
      scope?: UnlockScope;
      passwordHash: string;
      expiresAt: number;
    };
    const id = value.documentId ?? value.statementId;
    const valueType = value.documentType ?? "statement"; // legacy statement proofs
    const valueScope = normScope(value.scope ?? null);
    const wantScope = normScope(scope);
    return (
      value.owner === owner &&
      valueType === documentType &&
      id === documentId &&
      value.expiresAt > Date.now() &&
      value.passwordHash === passwordHashOf(password, key) &&
      // scope binding (applicable scope); legacy proofs without scope allowed only when saving unscoped
      valueScope.accountId === wantScope.accountId &&
      valueScope.ruleId === wantScope.ruleId &&
      valueScope.institutionKey === wantScope.institutionKey
    );
  } catch {
    return false;
  }
}

/** Issue a short-lived signed proof AND persist server-side single-use authorization. */
export async function issuePasswordProof(
  db: Pool,
  owner: string,
  documentType: PdfDocumentType,
  documentId: string,
  password: string,
  scope: UnlockScope,
  key: string,
) {
  const tokenId = randomUUID();
  const expiresAt = Date.now() + 5 * 60_000;
  const token = passwordProof(
    owner,
    documentType,
    documentId,
    password,
    scope,
    key,
    tokenId,
    expiresAt,
  );
  await withOwner(db, owner, async (client) => {
    await client.query(
      "INSERT INTO panam.unlock_proofs(owner_id,token_id,document_type,document_id,scope,password_hash,expires_at) VALUES($1,$2,$3,$4,$5,decode($6,'hex'),to_timestamp($7/1000.0))",
      [
        owner,
        tokenId,
        documentType,
        documentId,
        JSON.stringify(normScope(scope)),
        createHashHex(password, key),
        expiresAt,
      ],
    );
  });
  return token;
}
function createHashHex(password: string, key: string) {
  return createHmac("sha256", key).update(password).digest("hex");
}

function proofTokenId(token: string): string | null {
  try {
    const [payload] = token.split(".");
    if (!payload) return null;
    const v = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
      tokenId?: string;
    };
    return typeof v.tokenId === "string" ? v.tokenId : null;
  } catch {
    return null;
  }
}

async function consumeUnlockProof(
  client: PoolClient,
  owner: string,
  token: string,
  operationHash: string,
): Promise<{ retry: boolean; resultCredentialId?: string }> {
  const tokenId = proofTokenId(token);
  if (!tokenId) throw new HttpError(409, "Invalid unlock proof.");
  const row = (
    await client.query<{
      consumed_at: Date | null;
      operation_hash: Buffer | null;
      result_credential_id: string | null;
    }>(
      "SELECT consumed_at,operation_hash,result_credential_id FROM panam.unlock_proofs WHERE owner_id=$1 AND token_id=$2 FOR UPDATE",
      [owner, tokenId],
    )
  ).rows[0];
  if (!row) throw new HttpError(409, "Invalid unlock proof.");
  if (row.consumed_at) {
    // retry after interrupted response vs replay after credential deletion; NEVER re-apply.
    if (row.operation_hash && Buffer.from(row.operation_hash).toString("hex") === operationHash) {
      return row.result_credential_id
        ? { retry: true, resultCredentialId: row.result_credential_id }
        : { retry: true };
    }
    throw new HttpError(409, "Unlock proof already used.");
  }
  // atomic claim; concurrency-safe
  const claimed = await client.query(
    "UPDATE panam.unlock_proofs SET consumed_at=clock_timestamp(),operation_hash=decode($2,'hex') WHERE owner_id=$1 AND token_id=$3 AND consumed_at IS NULL",
    [owner, operationHash, tokenId],
  );
  if (!claimed.rowCount) throw new HttpError(409, "Unlock proof already used.");
  return { retry: false };
}

const passwordMetadataSql = `SELECT p.id, p.account_id AS "accountId", a.name AS "accountName",
  p.rule_id AS "ruleId", r.sender AS "ruleSender", p.institution_key AS "institutionKey",
  p.created_at AS "createdAt", p.updated_at AS "updatedAt"
  FROM panam.statement_passwords p
  LEFT JOIN panam.accounts a ON a.owner_id=p.owner_id AND a.id=p.account_id
  LEFT JOIN panam.email_import_rules r ON r.owner_id=p.owner_id AND r.id=p.rule_id`;
async function passwordMetadata(client: PoolClient, id: string) {
  return (await client.query(`${passwordMetadataSql} WHERE p.id=$1`, [id])).rows[0] ?? null;
}

/** Statement-to-ledger reconciliation for one section (read-only; no mutation). */
async function reconcileSection(
  client: PoolClient,
  owner: string,
  statementId: string,
  sectionId: string,
) {
  const source = await readSourceReview(client, statementId);
  const review = source.section_review;
  if (!review || review.mode !== "sections")
    throw new HttpError(409, "This statement is not organized by account sections.");
  const section = review.sections.find((item) => item.sectionId === sectionId);
  if (!section) throw new HttpError(404, "Statement section not found.");
  if (!section.targetAccountId)
    throw new HttpError(409, "Select a target account for this section before reconciling.");
  if (section.periodEnd === null || section.closingBalance === null)
    throw new HttpError(
      409,
      "Statement period end and closing balance are required for reconciliation.",
    );

  const account = await requireStatementAccount(
    client,
    section.targetAccountId,
    section.instrument,
  );

  const { rows: txRows } = await client.query<{
    id: string;
    amount_minor: string;
    local_date: string;
    type: string;
    account_id: string | null;
    to_account_id: string | null;
  }>(
    `SELECT id, amount_minor::text, local_date::text, type::text, account_id, to_account_id
     FROM panam.transactions
     WHERE owner_id=$1::uuid AND (account_id=$2 OR to_account_id=$2)
       AND deleted_at_ms IS NULL`,
    [owner, account.id],
  );

  const transactions = txRows.map(
    (row) =>
      ({
        id: row.id,
        createdAt: 0,
        updatedAt: 0,
        deviceId: "statement-reconciliation",
        amountMinor: Number(row.amount_minor),
        occurredAt: 0,
        localDate: row.local_date,
        note: "",
        type: row.type as TransactionType,
        accountId: row.account_id ?? undefined,
        toAccountId: row.to_account_id ?? undefined,
        isSplit: false,
        isLendingRepayment: false,
        isCardPaymentSettlement: false,
      }) as Transaction,
  );

  let cardPayments: {
    readonly cardId: string;
    readonly amountMinor: number;
    readonly date: string;
  }[] = [];
  if (account.type === "creditCard") {
    const { rows: cpRows } = await client.query<{
      card_id: string;
      amount_minor: string;
      date: string;
    }>(
      `SELECT card_id, amount_minor::text, date::text
       FROM panam.card_payments
       WHERE owner_id=$1::uuid AND card_id=$2 AND deleted_at_ms IS NULL`,
      [owner, account.id],
    );
    cardPayments = cpRows.map((row) => ({
      cardId: row.card_id,
      amountMinor: Number(row.amount_minor),
      date: row.date,
    }));
  }

  return statementLedgerReconciliation({
    sectionId,
    account,
    periodEnd: section.periodEnd,
    closingBalance: section.closingBalance,
    transactions,
    cardPayments,
  });
}

export function statementImports(db: Pool, keys: Record<string, string>, activeKeyId: string) {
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
        throw new HttpError(400, "Choose a valid PDF file or staged statement attachment.");
      }
      const file = form.get("file"),
        messageId = form.get("messageId"),
        attachmentId = form.get("attachmentId");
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
        const input = z
          .object({ messageId: uuid, attachmentId: uuid })
          .safeParse({ messageId, attachmentId });
        if (!input.success) throw new HttpError(400, "Choose a staged statement attachment.");
        const stored = await withOwner(db, owner, async (client) => {
          const row = (
            await client.query<{ filename: string; bytes: Buffer; sha256: string }>(
              "SELECT filename,bytes,sha256 FROM panam.email_import_attachments WHERE id=$1 AND message_id=$2",
              [input.data.attachmentId, input.data.messageId],
            )
          ).rows[0];
          if (!row) throw new HttpError(404, "Statement attachment not found.");
          // FI2.4: any owned staged attachment can enter statement review;
          // the original rule kind is a routing hint, not an authorization gate.
          // Owner isolation + staged-source integrity are preserved by withOwner,
          // requireStagedAttachment and the digest check below.
          const linked = await client.query(
            "SELECT 1 FROM panam.email_import_messages m JOIN panam.email_import_matches x ON x.owner_id=m.owner_id AND x.message_id=m.id JOIN panam.email_import_tasks t ON t.owner_id=x.owner_id AND t.run_id=x.run_id AND t.rule_id=x.rule_id WHERE m.id=$1 AND x.owner_id=$2",
            [input.data.messageId, owner],
          );
          if (!linked.rowCount) throw new HttpError(404, "Statement attachment not found.");
          return row;
        });
        bytes = stored.bytes;
        name = stored.filename;
        sha = stored.sha256;
        sourceMessage = input.data.messageId;
        sourceAttachment = input.data.attachmentId;
        if (digest(bytes) !== sha)
          throw new HttpError(503, "Statement attachment integrity check failed.");
      }
      if (bytes.length < 8 || !bytes.subarray(0, 5).equals(Buffer.from("%PDF-")))
        throw new HttpError(400, "The selected source is not a valid PDF.");
      return withOwner(db, owner, async (client) => {
        await lockWorkspace(client, owner);
        if (typeof restoreId === "string")
          return restoreDocumentSource(client, owner, "statement", restoreId, sha, bytes);
        const prior = (
          await client.query<{ id: string; source_deleted_at: Date | null }>(
            "SELECT id,source_deleted_at FROM panam.statement_imports WHERE sha256=decode($1,'hex')",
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
        // B5.4b per-owner quota (concurrency-safe under lockWorkspace; no schema; no ledger effect)
        const { assertStorageQuota } = await import("./storage-quota");
        await assertStorageQuota(client, owner, {
          sourceDocumentBytes: sourceAttachment ? 0 : bytes.length,
        });
        const id = randomUUID();
        const stored = await client.query(
          "INSERT INTO panam.statement_imports(owner_id,id,message_id,attachment_id,source_name,source_bytes,sha256) VALUES($1,$2,$3,$4,$5,$6,decode($7,'hex')) RETURNING id",
          [owner, id, sourceMessage, sourceAttachment, name, sourceAttachment ? null : bytes, sha],
        );
        return { id: stored.rows[0].id, duplicate: false, filename: name };
      });
    },
    async unlock(owner: string, request: Request): Promise<UnlockResult> {
      const parsed = z
        .object({
          id: uuid,
          password: z.string().max(256).optional(),
          accountId: z.string().nullable(),
          ruleId: uuid.nullable(),
          institution: z.string().nullable(),
        })
        .safeParse(await request.json().catch(() => null));
      if (!parsed.success) throw new HttpError(400, "Check the statement unlock request.");
      const { id, password, accountId, ruleId, institution } = parsed.data;
      const source = await withOwner(db, owner, (client) => readStatementSource(client, id));
      async function classify(text: string, incomplete?: true) {
        return withOwner(db, owner, async (client) => {
          await lockWorkspace(client, owner);
          const review = await persistStatementClassification(client, owner, id, text, incomplete);
          return {
            sectioned: review.mode === "sections",
            sourceIdentity: review.mode === "single" ? review.identity : null,
          };
        });
      }
      const saved = await withOwner(
        db,
        owner,
        async (client) =>
          (
            await client.query(
              "SELECT * FROM panam.statement_passwords WHERE (account_id IS NULL OR account_id=$1) AND (rule_id IS NULL OR rule_id=$2) AND (institution_key IS NULL OR institution_key=$3) ORDER BY (account_id IS NOT NULL)::int+(rule_id IS NOT NULL)::int+(institution_key IS NOT NULL)::int DESC,updated_at DESC LIMIT 4",
              [accountId, ruleId, institutionKey(institution)],
            )
          ).rows,
      );
      const unencrypted = await extractStatementPdf(source);
      if (unencrypted.status === "ok")
        return {
          status: "unlocked" as const,
          text: unencrypted.text,
          ...(await classify(unencrypted.text, unencrypted.incomplete)),
          pageCount: unencrypted.pageCount,
          rememberedPasswordId: null,
          canRemember: false,
        };
      if (unencrypted.status === "malformed") return { status: "malformed" as const };
      const attempts: Array<{ password: string; id: string | null }> = [];
      if (password) attempts.push({ password, id: null });
      for (const row of saved) {
        const scope = {
          accountId: row.account_id,
          ruleId: row.rule_id,
          institutionKey: row.institution_key,
        };
        attempts.push({ password: openStatementPassword(owner, scope, row, keys), id: row.id });
      }
      if (attempts.length === 0) return { status: "password-required" as const };
      for (const attempt of attempts.slice(0, 5)) {
        const result = await extractStatementPdf(source, attempt.password || undefined);
        if (result.status === "ok") {
          const scope: UnlockScope = {
            accountId: accountId ?? null,
            ruleId: ruleId ?? null,
            institutionKey: institutionKey(institution),
          };
          return {
            status: "unlocked" as const,
            text: result.text,
            ...(await classify(result.text, result.incomplete)),
            pageCount: result.pageCount,
            rememberedPasswordId: attempt.id,
            canRemember: true,
            unlockToken: await issuePasswordProof(
              db,
              owner,
              "statement",
              id,
              attempt.password,
              scope,
              keys[activeKeyId] ?? "",
            ),
          };
        }
        if (result.status === "malformed") return { status: "malformed" as const };
      }
      return {
        status: password ? ("incorrect-password" as const) : ("password-required" as const),
      };
    },
    async saveExtraction(owner: string, request: Request) {
      const body = await request.json().catch(() => null);
      const input = z
        .object({
          id: uuid,
          revision: uuid,
          facts: statementFacts,
          fieldProvenance: fieldProvenance.optional(),
          lines: z.array(statementLine).max(maxReviewLines),
        })
        .safeParse(body);
      if (!input.success) throw new HttpError(400, "Check the extracted statement.");
      if (containsCredentialField(input.data))
        throw new HttpError(
          400,
          "Credential values cannot be stored with statement extraction data.",
        );
      const { id, revision, facts, lines } = input.data;
      return withOwner(db, owner, async (client) => {
        await lockWorkspace(client, owner);
        const statement = await readDocumentReview(client, "statement_imports", id);
        if (statement.source_deleted_at) throw new HttpError(404, "Statement source not found.");
        checkReviewRevision(statement.revision, revision, "Statement");
        await requireLegacyStatement(client, owner, id);
        await rewriteReviewLines(client, owner, id, lines, false);
        const previousProvenance = fieldProvenance.parse(statement.metadata.fieldProvenance ?? {});
        const userConfirmed = Object.entries(previousProvenance).filter(
          ([field, evidence]) =>
            evidence.origin === "user-confirmed" && Object.hasOwn(statement.metadata, field),
        );
        const metadata = {
          ...statement.metadata,
          ...facts,
          ...Object.fromEntries(userConfirmed.map(([field]) => [field, statement.metadata[field]])),
        };
        const provenance = {
          ...(input.data.fieldProvenance ?? previousProvenance),
          ...Object.fromEntries(userConfirmed),
        };
        const nextRevision = await writeReviewMetadata(client, "statement_imports", id, {
          ...metadata,
          ...(Object.keys(provenance).length ? { fieldProvenance: provenance } : {}),
        });
        return { saved: true, lines: lines.length, revision: nextRevision };
      });
    },
    async list(owner: string, offset: number) {
      return withOwner(db, owner, async (client) => {
        const imports = await client.query<{
          id: string;
          section_review: Awaited<ReturnType<typeof readSourceReview>>["section_review"];
        }>(
          `SELECT s.id,source_name AS "sourceName",encode(sha256,'hex') AS sha256,
             metadata-'reviewRevision' AS metadata,coalesce(metadata->>'reviewRevision',s.id::text) AS revision,
             source_deleted_at AS "sourceDeletedAt",created_at AS "createdAt",section_review,
             (SELECT CASE WHEN count(DISTINCT r.id)=1 THEN min(r.id::text) END
              FROM panam.email_import_matches m
              JOIN panam.email_import_rules r ON r.owner_id=m.owner_id AND r.id=m.rule_id
              WHERE m.owner_id=s.owner_id AND m.message_id=s.message_id) AS "sourceRuleId",
             coalesce((SELECT jsonb_agg(jsonb_build_object(
               'id',l.id,'statementId',l.statement_id,'sectionId',l.section_id,'fingerprint',l.fingerprint,
               'extracted',l.extracted,'confirmed',l.confirmed,'transactionId',l.transaction_id,
               'linkedExisting',l.linked_existing,'decision',l.decision
             ) ORDER BY l.ordinal) FROM panam.statement_review_lines l
               WHERE l.owner_id=s.owner_id AND l.statement_id=s.id), '[]'::jsonb) AS lines
           FROM panam.statement_imports s ORDER BY created_at DESC, s.id LIMIT 20 OFFSET $1`,
          [offset],
        );
        return {
          statements: imports.rows.map(({ section_review, ...item }) => ({
            ...item,
            sourceIdentity: section_review?.mode === "single" ? section_review.identity : null,
            sectionReview:
              section_review?.mode === "sections"
                ? {
                    mode: section_review.mode,
                    warnings: section_review.warnings,
                    sections: section_review.sections.map(({ approvalHash, ...section }) => {
                      void approvalHash;
                      return section;
                    }),
                  }
                : null,
          })),
        };
      });
    },
    async decide(owner: string, request: Request) {
      const body = await request.json().catch(() => null);
      const section = sectionInput.safeParse(body);
      if (section.success)
        return withOwner(db, owner, (client) => decideSection(client, owner, section.data));
      const parsed = reviewInput.safeParse(body);
      if (!parsed.success) throw new HttpError(400, "Check statement review changes.");
      const input = parsed.data;
      if (containsCredentialField(input))
        throw new HttpError(400, "Credential values cannot be stored with statement review data.");
      if (input.operation === "delete-source")
        return retentionService(db).deleteStatementSource(owner, input.id);
      if (input.operation === "approve") {
        const selected = new Set(input.selected);
        if (
          selected.size !== input.selected.length ||
          Object.keys(input.duplicateDecisions ?? {}).some((id) => !selected.has(id))
        )
          throw new HttpError(409, "Choose approval decisions for the selected statement rows.");
        const outcomes = [] as {
          id: string;
          status: "imported" | "failed";
          transactionId?: string;
          linkedExisting?: boolean;
          message?: string;
        }[];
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
                  input.duplicateDecisions?.[lineId],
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
                  : "Could not approve this statement transaction. Refresh and retry.",
            });
          }
        }
        return { outcomes };
      }
      if (input.operation === "matches")
        return withOwner(db, owner, async (client) => {
          await lockWorkspace(client, owner);
          const source = await requireLegacyStatement(client, owner, input.id);
          const row = await readStatementLine(client, input.id, input.lineId);
          const draft = await approvalDraft(client, input.id, input.revision, row);
          const verified = findVerifiedRow(source, draft);
          const { duplicateToken, matches } = await statementMatches(
            client,
            input.lineId,
            input.revision,
            draft,
            input.id,
            verified?.referenceHash,
            !!verified,
            await syncedStatementTransactions(client, input.id),
          );
          return { duplicateToken, matches };
        });
      return withOwner(db, owner, async (client) => {
        await lockWorkspace(client, owner);
        const statement = await readDocumentReview(client, "statement_imports", input.id);
        checkReviewRevision(statement.revision, input.revision, "Statement");
        await requireLegacyStatement(client, owner, input.id);
        if (input.operation === "ignore") {
          const selected = [...new Set(input.selected)];
          const owned = await client.query(
            "SELECT id FROM panam.statement_review_lines WHERE statement_id=$1 AND id=ANY($2::uuid[])",
            [input.id, selected],
          );
          if (owned.rowCount !== selected.length)
            throw new HttpError(404, "Some statement lines were not found.");
          const updated = await client.query(
            "UPDATE panam.statement_review_lines SET decision='ignored' WHERE statement_id=$1 AND id=ANY($2::uuid[]) AND decision IS NULL",
            [input.id, selected],
          );
          const revision = updated.rowCount
            ? await writeReviewMetadata(client, "statement_imports", input.id, statement.metadata)
            : statement.revision;
          return { ignored: updated.rowCount, revision };
        }
        if (statement.source_deleted_at)
          throw new HttpError(409, "Restore the source before editing extracted fields.");
        await rewriteReviewLines(client, owner, input.id, input.lines, true);
        const editedProvenance =
          input.fieldProvenance ?? fieldProvenance.parse(statement.metadata.fieldProvenance ?? {});
        const provenance = Object.fromEntries(
          Object.entries(editedProvenance).map(([field, evidence]) => [
            field,
            input.confirmedFields?.includes(field)
              ? { ...evidence, origin: "user-confirmed" as const }
              : evidence,
          ]),
        );
        const revision = await writeReviewMetadata(client, "statement_imports", input.id, {
          ...statement.metadata,
          ...input.facts,
          fieldProvenance: provenance,
        });
        return { saved: true, revision };
      });
    },
    async passwords(owner: string, request: Request) {
      const parsed = passwordInput.safeParse(await request.json().catch(() => null));
      if (!parsed.success) throw new HttpError(400, "Check password association.");
      const input = parsed.data;
      return withOwner(db, owner, async (client) => {
        if (input.operation === "delete") {
          // No statement or password required; owner isolation is enforced by RLS + owner filter.
          await client.query("DELETE FROM panam.statement_passwords WHERE id=$1 AND owner_id=$2", [
            input.id,
            owner,
          ]);
          return { deleted: true };
        }
        const documentType = input.documentType ?? "statement";
        const sourceTable =
          documentType === "investment" ? "panam.investment_imports" : "panam.statement_imports";
        const unlock = (
          await client.query(
            `SELECT 1 FROM ${sourceTable} WHERE id=$1 AND source_deleted_at IS NULL`,
            [input.statementId],
          )
        ).rows[0];
        if (!unlock)
          throw new HttpError(
            404,
            documentType === "investment"
              ? "Investment source not found."
              : "Statement source not found.",
          );
        // scope binding computed before verification
        const scope = {
          accountId: input.accountId,
          ruleId: input.ruleId,
          institutionKey: institutionKey(input.institutionKey),
        };
        const unlockKey = keys[activeKeyId] ?? "";
        if (
          !verifyPasswordProof(
            input.unlockToken,
            owner,
            documentType,
            input.statementId,
            input.password,
            scope,
            unlockKey,
          )
        )
          throw new HttpError(
            409,
            "Unlock the document successfully and confirm before remembering its password.",
          );
        if (input.accountId) {
          const found = await client.query(
            "SELECT 1 FROM panam.accounts WHERE id=$1 AND type IN('bank','creditCard') AND deleted_at_ms IS NULL",
            [input.accountId],
          );
          if (!found.rowCount) throw new HttpError(400, "Choose an existing bank or card account.");
        }
        if (input.ruleId) {
          // FI2.4: the rule kind is a routing hint, not an authorization gate.
          // Owner isolation is enforced by RLS (the rule belongs to the caller's owner);
          // any owned import rule can scope a statement-password credential.
          const found = await client.query("SELECT 1 FROM panam.email_import_rules WHERE id=$1", [
            input.ruleId,
          ]);
          if (!found.rowCount) throw new HttpError(400, "Choose an existing import rule.");
        }
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
          `${owner}:statement-password:${JSON.stringify(scope)}`,
        ]);
        // B4.3b.1: single-use authorization + retry-safe idempotent + replay-after-delete protection.
        const operationHash = digest(
          JSON.stringify([
            "save",
            documentType,
            input.id ?? null,
            input.statementId,
            scope,
            passwordHashOf(input.password, unlockKey),
          ]),
        );
        const consumed = await consumeUnlockProof(client, owner, input.unlockToken, operationHash);
        if (consumed.retry && consumed.resultCredentialId) {
          const meta = await passwordMetadata(client, consumed.resultCredentialId).catch(
            () => null,
          );
          if (meta)
            return {
              saved: true,
              credential: { id: consumed.resultCredentialId, ...(meta as object) },
            };
          // credential no longer exists -> rejected; never recreated.
          throw new HttpError(409, "Unlock proof already used; re-unlock to retry.");
        }
        if (consumed.retry)
          throw new HttpError(409, "Unlock proof already used; re-unlock to retry.");
        const encrypted = sealStatementPassword(
          owner,
          scope,
          input.password,
          activeKeyId,
          keys[activeKeyId] ?? "",
        );
        let savedId: string;
        if (input.id) {
          const collision = await client.query(
            "SELECT 1 FROM panam.statement_passwords WHERE id<>$1 AND account_id IS NOT DISTINCT FROM $2 AND rule_id IS NOT DISTINCT FROM $3 AND institution_key IS NOT DISTINCT FROM $4 LIMIT 1",
            [input.id, scope.accountId, scope.ruleId, scope.institutionKey],
          );
          if (collision.rowCount)
            throw new HttpError(
              409,
              "A password is already saved for this association. Replace that entry instead.",
            );
          const updated = await client.query(
            "UPDATE panam.statement_passwords SET account_id=$3,rule_id=$4,institution_key=$5,key_id=$6,nonce=$7,tag=$8,ciphertext=$9,updated_at=clock_timestamp() WHERE id=$1 AND owner_id=$2",
            [
              input.id,
              owner,
              scope.accountId,
              scope.ruleId,
              scope.institutionKey,
              encrypted.keyId,
              encrypted.nonce,
              encrypted.tag,
              encrypted.ciphertext,
            ],
          );
          if (!updated.rowCount) throw new HttpError(404, "Saved statement password not found.");
          savedId = input.id;
        } else {
          const existing = (
            await client.query<{ id: string }>(
              "SELECT id FROM panam.statement_passwords WHERE account_id IS NOT DISTINCT FROM $1 AND rule_id IS NOT DISTINCT FROM $2 AND institution_key IS NOT DISTINCT FROM $3 FOR UPDATE",
              [scope.accountId, scope.ruleId, scope.institutionKey],
            )
          ).rows[0];
          if (existing) {
            await client.query(
              "UPDATE panam.statement_passwords SET key_id=$2,nonce=$3,tag=$4,ciphertext=$5,updated_at=clock_timestamp() WHERE id=$1",
              [existing.id, encrypted.keyId, encrypted.nonce, encrypted.tag, encrypted.ciphertext],
            );
            savedId = existing.id;
          } else {
            savedId = randomUUID();
            await client.query(
              "INSERT INTO panam.statement_passwords(owner_id,id,account_id,rule_id,institution_key,key_id,nonce,tag,ciphertext) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)",
              [
                owner,
                savedId,
                scope.accountId,
                scope.ruleId,
                scope.institutionKey,
                encrypted.keyId,
                encrypted.nonce,
                encrypted.tag,
                encrypted.ciphertext,
              ],
            );
          }
        }
        await client
          .query(
            "UPDATE panam.unlock_proofs SET result_credential_id=$2 WHERE owner_id=$1 AND token_id=$3",
            [owner, savedId, proofTokenId(input.unlockToken)],
          )
          .catch(() => {});
        // Safe metadata only; no plaintext, ciphertext, key material or unlock token.
        const base = {
          id: savedId,
          institutionKey: scope.institutionKey,
          accountId: scope.accountId,
          accountName: null as string | null,
          ruleId: scope.ruleId,
          ruleSender: null as string | null,
          createdAt: null as string | null,
          updatedAt: null as string | null,
        };
        const meta = await passwordMetadata(client, savedId).catch(() => null);
        return { saved: true, credential: { ...base, ...(meta ?? {}) } };
      });
    },
    async listPasswords(owner: string) {
      return withOwner(db, owner, async (client) => {
        const rows = (await client.query(`${passwordMetadataSql} ORDER BY p.updated_at DESC, p.id`))
          .rows;
        return { credentials: rows };
      });
    },
    async reconcile(owner: string, request: Request) {
      const body = await request.json().catch(() => null);
      const parsed = reconcileInput.safeParse(body);
      if (!parsed.success) throw new HttpError(400, "Check reconciliation request.");
      return withOwner(db, owner, async (client) =>
        reconcileSection(client, owner, parsed.data.statementId, parsed.data.sectionId),
      );
    },
  };
}

async function readStatementLine(client: PoolClient, statementId: string, lineId: string) {
  const row = (
    await client.query<{
      id: string;
      confirmed: unknown;
      decision: string | null;
      transaction_id: string | null;
      linked_existing: boolean;
    }>(
      "SELECT id,confirmed,decision,transaction_id,linked_existing FROM panam.statement_review_lines WHERE statement_id=$1 AND id=$2 FOR UPDATE",
      [statementId, lineId],
    )
  ).rows[0];
  if (!row) throw new HttpError(404, "Statement line not found.");
  return row;
}

async function approvalDraft(
  client: PoolClient,
  statementId: string,
  revision: string,
  row: Awaited<ReturnType<typeof readStatementLine>>,
) {
  if (row.decision) throw new HttpError(409, "This statement line already has a decision.");
  const statement = await readDocumentReview(client, "statement_imports", statementId);
  checkReviewRevision(statement.revision, revision, "Statement");
  return validateApprovalDraft(row.confirmed);
}

function validateApprovalDraft(value: unknown) {
  const candidate = statementDraft.safeParse(value);
  if (!candidate.success)
    throw new HttpError(
      422,
      "Confirm the amount, direction, date, account, category and payment method before approval.",
    );
  const draft = candidate.data;
  if (
    (draft.isCredit && !["income", "refund", "interest", "dividend"].includes(draft.type)) ||
    (!draft.isCredit && !["expense", "taxAndFee"].includes(draft.type))
  )
    throw new HttpError(422, "Confirm a transaction type that matches the statement direction.");
  if (requiresSpecializedWorkflow(draft.description))
    throw new HttpError(
      422,
      "Use the matching card payment, transfer, withdrawal, EMI or repayment workflow for this statement line.",
    );
  return draft;
}

async function statementMatches(
  client: PoolClient,
  lineId: string,
  revision: string,
  draft: z.infer<typeof statementDraft>,
  statementId: string,
  referenceHash?: string,
  canLink = true,
  sourceTransactions: readonly string[] = [],
) {
  const posting = {
    accountId: draft.accountId,
    amountMinor: draft.amountMinor,
    localDate: draft.localDate,
    direction: draft.isCredit ? ("credit" as const) : ("debit" as const),
  };
  const references = await networkReferenceMatches(client, posting, referenceHash);
  const referenceTransactions = [...references.matching].sort();
  const rows = await findLedgerMatches(client, posting, referenceTransactions, sourceTransactions);
  const alreadyLinked = rows.length
    ? new Set(
        (
          await client.query<{ transaction_id: string }>(
            "SELECT transaction_id FROM panam.statement_review_lines WHERE statement_id=$1 AND transaction_id=ANY($2::text[])",
            [statementId, rows.map((row) => row.id)],
          )
        ).rows.map((row) => row.transaction_id),
      )
    : new Set<string>();
  const matches = rows.map((row) => ({
    id: row.id,
    amountMinor: Number(row.amount_minor),
    localDate: row.local_date,
    name: row.name.slice(0, 150),
    linkable:
      canLink &&
      ledgerMatchLinkable(posting, row) &&
      !alreadyLinked.has(row.id) &&
      !references.conflicting.has(row.id) &&
      (!references.matching.size || references.matching.has(row.id)),
  }));
  const duplicateToken = rows.length
    ? digest(
        sortedStringify([
          lineId,
          revision,
          draft,
          rows[0]!.count,
          rows[0]!.latest,
          referenceTransactions,
          rows.map((row, index) => [row.id, row.revision, matches[index]!.linkable]),
        ]),
      )
    : null;
  return {
    duplicateToken,
    matches,
    referenceHash,
    referenceTransactions,
  };
}

/** Local approval provenance is advisory. Original bytes establish document
 * identity. The earlier extracted-text fingerprint can only suggest a match. */
async function syncedStatementTransactions(client: PoolClient, statementId: string) {
  const { rows } = await client.query<{ id: string }>(
    `SELECT DISTINCT c.payload->>'approvedTransactionId' AS id
     FROM panam.statement_imports s
     JOIN panam.import_candidates c ON c.owner_id=s.owner_id
     JOIN panam.import_batches b ON b.owner_id=c.owner_id AND b.id=c.batch_id
     WHERE s.id=$1 AND b.kind='statement' AND c.status='accepted'
       AND jsonb_typeof(c.payload->'approvedTransactionId')='string'
       AND (
         starts_with(c.fingerprint, 'statement-section:' || encode(s.sha256,'hex') || ':') OR
         starts_with(c.fingerprint, 'statement-section:' || (s.section_review->>'textDigest') || ':')
       )
     ORDER BY id`,
    [statementId],
  );
  return rows.map(({ id }) => id);
}

function findVerifiedRow(
  source: Awaited<ReturnType<typeof requireLegacyStatement>>,
  draft: z.infer<typeof statementDraft>,
) {
  return source.verifiedRows?.find(
    (row) =>
      row.sourceLine !== undefined &&
      row.sourceLine === draft.sourceLine &&
      row.localDate === draft.localDate &&
      row.amountMinor === draft.amountMinor &&
      row.isCredit === draft.isCredit,
  );
}

function approvalHash(
  statementId: string,
  lineId: string,
  revision: string,
  decision?: DuplicateDecision,
) {
  return digest(sortedStringify(["statement", statementId, lineId, revision, decision ?? null]));
}

async function approveLine(
  client: PoolClient,
  owner: string,
  statementId: string,
  lineId: string,
  revision: string,
  decision?: DuplicateDecision,
) {
  await lockWorkspace(client, owner);
  const row = await readStatementLine(client, statementId, lineId);
  const source = await readSourceReview(client, statementId);
  if (source.section_review?.mode === "sections")
    throw new HttpError(409, "Review this statement by its source account sections.");
  if (row.decision === "imported" && row.transaction_id) {
    await checkImportApprovalReceipt(
      client,
      owner,
      lineId,
      approvalHash(statementId, lineId, revision, decision),
      true,
    );
    checkApprovalRetry(row.transaction_id, row.linked_existing, decision?.linkTransactionId);
    return {
      id: lineId,
      status: "imported" as const,
      transactionId: row.transaction_id,
      linkedExisting: row.linked_existing,
    };
  }
  const classified = await requireLegacyStatement(client, owner, statementId);
  const draft = await approvalDraft(client, statementId, revision, row);
  if (
    draft.sourceLine !== undefined &&
    !classified.verifiedRows?.some((row) => row.sourceLine === draft.sourceLine)
  )
    throw new HttpError(409, "This row does not belong to the original statement.");
  if (draft.sourceLine !== undefined) {
    const used = await client.query(
      `SELECT 1 FROM panam.statement_review_lines WHERE statement_id=$1 AND decision='imported'
       AND coalesce(confirmed->>'sourceLine', extracted->>'sourceLine')=$2 LIMIT 1`,
      [statementId, String(draft.sourceLine)],
    );
    if (used.rowCount)
      throw new HttpError(409, "This printed statement row already has an approval.");
  }
  const account = await requireStatementAccount(
    client,
    draft.accountId,
    classified.identity.instrument,
  );
  const verified = findVerifiedRow(classified, draft);
  const matches = await statementMatches(
    client,
    lineId,
    revision,
    draft,
    statementId,
    verified?.referenceHash,
    !!verified,
    await syncedStatementTransactions(client, statementId),
  );
  return postStatementLine(
    client,
    owner,
    statementId,
    lineId,
    revision,
    draft,
    account,
    source.message_id,
    matches,
    decision,
  );
}

async function requireStatementAccount(
  client: PoolClient,
  accountId: string,
  instrument?: "bank" | "creditCard" | null,
) {
  const accountRow = (
    await client.query<{ row: Record<string, unknown> }>(
      "SELECT to_jsonb(a) AS row FROM panam.accounts a WHERE a.id=$1 AND a.deleted_at_ms IS NULL AND a.type IN ('bank','creditCard')",
      [accountId],
    )
  ).rows[0];
  const account = accountRow
    ? payloadSchema.shape.accounts.element.safeParse(decode(accountRow.row))
    : null;
  if (!account?.success || (instrument && account.data.type !== instrument))
    throw new HttpError(
      422,
      "Choose an existing bank or credit card account compatible with the statement.",
    );
  return account.data as unknown as Account;
}

async function postStatementLine(
  client: PoolClient,
  owner: string,
  statementId: string,
  lineId: string,
  revision: string,
  draft: z.infer<typeof statementDraft>,
  account: Account,
  messageId: string | null,
  review: Awaited<ReturnType<typeof statementMatches>>,
  decision?: DuplicateDecision,
) {
  const hash = approvalHash(statementId, lineId, revision, decision);
  await checkImportApprovalReceipt(client, owner, lineId, hash, false);
  const evidence: FinancialImportEvidence = {
    kind: messageId ? "gmail-statement" : "manual-statement",
    sourceId: statementId,
    rowId: lineId,
  };
  const target = resolveDuplicateDecision(
    review.duplicateToken,
    review.matches,
    decision,
    review.referenceTransactions,
  );
  if (target) {
    if (
      (
        await client.query(
          "SELECT 1 FROM panam.statement_review_lines WHERE statement_id=$1 AND transaction_id=$2 LIMIT 1",
          [statementId, target],
        )
      ).rowCount
    )
      throw new HttpError(
        409,
        "This transaction is already linked to another row in this document.",
      );
    await commitImportEvidenceLink(client, owner, target, lineId, hash, evidence);
    await recordStatementLink(client, statementId, lineId, target, true, review.referenceHash);
    return { id: lineId, status: "imported" as const, transactionId: target, linkedExisting: true };
  }
  const category = await client.query(
    "SELECT 1 FROM panam.categories WHERE id=$1 AND deleted_at_ms IS NULL",
    [draft.categoryId],
  );
  if (!category.rowCount) throw new HttpError(422, "Choose an existing category.");
  if (draft.paymentMethod && !isPaymentMethodCompatible(draft.paymentMethod, account))
    throw new HttpError(422, "Choose a payment method compatible with this account.");
  const initial = await receipt(client);
  if (!initial) throw new HttpError(409, "Set up the cloud workspace before approving imports.");
  const checkpoint = await workspaceCheckpoint(client, initial.id);
  const id = randomUUID();
  const now = Date.now();
  const transaction = {
    id,
    createdAt: now,
    updatedAt: now,
    deviceId: "financial-imports",
    financialImportEvidence: [evidence],
    amountMinor: draft.amountMinor,
    type: draft.type as TransactionType,
    localDate: draft.localDate,
    occurredAt: startOfLocalDayInstant(draft.localDate),
    note: draft.description,
    merchantName: draft.description,
    accountId: draft.accountId,
    categoryId: draft.categoryId,
    ...(draft.paymentMethod ? { paymentMethod: draft.paymentMethod } : {}),
    isSplit: false,
    isLendingRepayment: false,
    isCardPaymentSettlement: false,
  } satisfies Transaction;
  const updatedAccount = applyTransaction(account, transaction.amountMinor, transaction.type);
  if (!isPaise(updatedAccount.balanceMinor))
    throw new HttpError(422, "The resulting balance exceeds the supported range.");
  payloadSchema.shape.transactions.element.parse(transaction);
  const changes: Change[] = [
    { store: "transactions", id, row: { ...transaction } },
    { store: "accounts", id: draft.accountId, row: { ...updatedAccount } },
  ];
  await commitWorkspaceCommand(
    client,
    owner,
    checkpoint,
    lineId,
    hash,
    changes,
    Buffer.byteLength(JSON.stringify(changes)),
  );
  await recordStatementLink(client, statementId, lineId, id, false, review.referenceHash);
  return { id: lineId, status: "imported" as const, transactionId: id, linkedExisting: false };
}

async function recordStatementLink(
  client: PoolClient,
  statementId: string,
  lineId: string,
  transactionId: string,
  linkedExisting: boolean,
  referenceHash: string | undefined,
) {
  await client.query(
    "UPDATE panam.statement_review_lines SET decision='imported',transaction_id=$3,linked_existing=$4,network_reference_hash=$5 WHERE statement_id=$1 AND id=$2",
    [statementId, lineId, transactionId, linkedExisting, referenceHash ?? null],
  );
}

async function decideSection(
  client: PoolClient,
  owner: string,
  input: z.infer<typeof sectionInput>,
) {
  const { id, sectionId, revision, targetAccountId } = input;
  await lockWorkspace(client, owner);
  const source = await readSourceReview(client, id);
  const review = source.section_review;
  const section =
    review?.mode === "sections"
      ? review.sections.find((item) => item.sectionId === sectionId)
      : undefined;
  if (!section || review?.mode !== "sections")
    throw new HttpError(404, "Statement section not found.");

  const { rows } = await client.query<{
    id: string;
    extracted: unknown;
    confirmed: unknown;
    decision: "imported" | "ignored" | null;
    transaction_id: string | null;
    linked_existing: boolean;
  }>(
    "SELECT id,extracted,confirmed,decision,transaction_id,linked_existing FROM panam.statement_review_lines WHERE statement_id=$1 AND section_id=$2 ORDER BY ordinal",
    [id, sectionId],
  );
  const approvalHash =
    input.operation === "section-approve" ? digest(sortedStringify(input)) : null;
  if (section.state === "approved" && approvalHash && section.approvalHash === approvalHash) {
    return {
      outcomes: rows
        .filter((row) => row.decision === "imported")
        .map((row) => ({
          id: row.id,
          status: "imported" as const,
          transactionId: row.transaction_id!,
          linkedExisting: row.linked_existing,
        })),
    };
  }
  if (source.source_deleted_at)
    throw new HttpError(409, "Restore the source before reviewing this section.");
  checkReviewRevision(section.revision, revision, "Statement");
  if (section.state !== "pending" && section.state !== "failed")
    throw new HttpError(409, "This statement section is closed or unresolved.");
  if (!review.extractionVerified && input.operation !== "section-ignore")
    throw new HttpError(
      409,
      "Open or unlock the original statement again before approving its rows.",
    );

  const pending = new Map(rows.filter((row) => !row.decision).map((row) => [row.id, row]));
  const selected =
    input.operation === "section-save"
      ? input.rows.map((row) => row.lineId)
      : input.operation === "section-matches"
        ? [input.lineId]
        : input.selected;
  if (new Set(selected).size !== selected.length || selected.some((lineId) => !pending.has(lineId)))
    throw new HttpError(409, "Choose pending rows from this statement section.");
  const account = await requireStatementAccount(client, targetAccountId, section.instrument);
  if (input.operation === "section-save") {
    await client.query(
      "UPDATE panam.statement_review_lines SET confirmed=NULL WHERE statement_id=$1 AND section_id=$2 AND decision IS NULL",
      [id, sectionId],
    );
    for (const { lineId, ...choices } of input.rows) {
      const evidence = statementLine.parse(pending.get(lineId)!.extracted);
      const draft = validateApprovalDraft({ ...evidence, ...choices, accountId: targetAccountId });
      if (draft.paymentMethod && !isPaymentMethodCompatible(draft.paymentMethod, account))
        throw new HttpError(422, "Choose a payment method compatible with this account.");
      await client.query("UPDATE panam.statement_review_lines SET confirmed=$2 WHERE id=$1", [
        lineId,
        draft,
      ]);
    }
    section.targetAccountId = targetAccountId;
    section.state = "pending";
    section.failure = null;
    section.revision = randomUUID();
    await writeSourceReview(client, id, review);
    return { saved: true, revision: section.revision };
  }
  if (section.targetAccountId !== targetAccountId)
    throw new HttpError(409, "Save the selected target account before reviewing this section.");
  if (input.operation === "section-ignore") {
    await client.query(
      "UPDATE panam.statement_review_lines SET decision='ignored' WHERE statement_id=$1 AND section_id=$2 AND id=ANY($3::uuid[])",
      [id, sectionId, selected],
    );
    section.state = selected.length === pending.size ? "ignored" : "pending";
    section.failure = null;
    section.revision = randomUUID();
    await writeSourceReview(client, id, review);
    return { ignored: selected.length, revision: section.revision };
  }
  function readDraft(lineId: string) {
    const draft = validateApprovalDraft(pending.get(lineId)!.confirmed);
    if (draft.accountId !== targetAccountId)
      throw new HttpError(409, "Reconfirm this row for the section's selected account.");
    return draft;
  }
  function referenceHash(lineId: string) {
    return statementReferenceHash(statementLine.parse(pending.get(lineId)!.extracted).sourceText);
  }
  if (input.operation === "section-matches") {
    const { duplicateToken, matches } = await statementMatches(
      client,
      input.lineId,
      revision,
      readDraft(input.lineId),
      id,
      referenceHash(input.lineId),
      true,
      await syncedStatementTransactions(client, id),
    );
    return { duplicateToken, matches };
  }

  if (
    selected.length !== pending.size ||
    Object.keys(input.duplicateDecisions ?? {}).some((lineId) => !pending.has(lineId))
  )
    throw new HttpError(
      409,
      "Approve all remaining rows in this section together or explicitly ignore rows first.",
    );

  // Keep a failed review state while rolling back every ledger, balance, revision
  // and provenance write made by this attempt. The owner lock spans both steps.
  await client.query("SAVEPOINT statement_section_approval");
  const outcomes: Awaited<ReturnType<typeof postStatementLine>>[] = [];
  let activeLine = selected[0]!;
  try {
    const posting: {
      lineId: string;
      draft: z.infer<typeof statementDraft>;
      matches: Awaited<ReturnType<typeof statementMatches>>;
    }[] = [];
    const sourceTransactions = await syncedStatementTransactions(client, id);
    // Use the ledger as it stood before this section's atomic approval. Distinct
    // printed occurrences can have identical dates and amounts.
    for (const lineId of pending.keys()) {
      activeLine = lineId;
      const draft = readDraft(lineId);
      const reference = referenceHash(lineId);
      if (
        reference &&
        posting.some(
          ({ draft: previous, matches }) =>
            matches.referenceHash === reference &&
            previous.amountMinor === draft.amountMinor &&
            previous.isCredit === draft.isCredit &&
            Math.abs(diffDays(previous.localDate, draft.localDate)) <= DATE_TOLERANCE_DAYS,
        )
      ) {
        throw new HttpError(
          409,
          "Two selected rows share the same reliable reference. Review them individually.",
        );
      }
      const matches = await statementMatches(
        client, lineId, revision, draft, id, reference, true, sourceTransactions,
      );
      posting.push({ lineId, draft, matches });
    }
    for (const { lineId, draft, matches } of posting) {
      activeLine = lineId;
      // Each preceding posting can change this same account's running balance.
      const currentAccount = await requireStatementAccount(
        client,
        targetAccountId,
        section.instrument,
      );
      outcomes.push(
        await postStatementLine(
          client,
          owner,
          id,
          lineId,
          revision,
          draft,
          currentAccount,
          source.message_id,
          matches,
          input.duplicateDecisions?.[lineId],
        ),
      );
    }
  } catch (error) {
    await client.query("ROLLBACK TO SAVEPOINT statement_section_approval");
    section.state = "failed";
    section.failure =
      error instanceof HttpError
        ? error.message
        : "Could not approve the statement section. Review its ledger links and retry.";
    await writeSourceReview(client, id, review);
    return { outcomes: [{ id: activeLine, status: "failed" as const, message: section.failure }] };
  }
  section.state = "approved";
  section.failure = null;
  section.approvalHash = approvalHash!;
  await writeSourceReview(client, id, review);
  return { outcomes };
}
