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

import { payloadSchema } from "../src/data/backup/v2";
import type { Change } from "../src/data/cloud/sync";
import type { Investment } from "../src/domain/models/entities";
import { isPaise } from "../src/domain/money";
import {
  extractInvestmentDocument,
  type InvestmentCandidate,
} from "../src/domain/import/investmentDocument";
import { HttpError } from "./auth";
import { withOwner } from "./db";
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
import { extractStatementPdf } from "./pdf-text";

const uuid = z.uuid();
const maxPdfBytes = 4 * 1024 * 1024;

const sourceInput = z.object({ messageId: uuid, attachmentId: uuid });

const approveInput = z.object({
  operation: z.literal("approve"),
  id: uuid,
  selected: z.array(uuid).min(1).max(100),
  /** explicit confirmation per requirement; no silent application. */
  confirmed: z.literal(true),
  /** confirmed existing investment mapping per line; keyed by line id. */
  investmentMapping: z.record(z.string(), z.string()).optional(),
});
const decideInput = z.discriminatedUnion("operation", [
  approveInput,
  z.object({ operation: z.literal("ignore"), id: uuid, selected: z.array(uuid).min(1).max(2000) }),
  z.object({ operation: z.literal("delete-source"), id: uuid }),
  z.object({
    operation: z.literal("save"),
    id: uuid,
    /** corrected candidate overrides merged into `confirmed`. */
    lines: z.array(z.record(z.string(), z.json())).max(2000).optional(),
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
        const prior = (
          await client.query<{ id: string }>(
            "SELECT id FROM panam.investment_imports WHERE sha256=decode($1,'hex')",
            [sha],
          )
        ).rows[0];
        if (prior) return { id: prior.id, duplicate: true, filename: name };
        // B5.4b.1 per-owner source-document quota (existing investment upload path; storage only; no investment feature change)
        const { assertStorageQuota } = await import("./storage-quota");
        await assertStorageQuota(client, owner, { sourceDocumentBytes: sourceAttachment ? 0 : bytes.length });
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
      const body = await request.json().catch(() => null);
      const input = z
        .object({
          id: uuid,
          metadata: z.record(z.string(), z.json()).optional(),
          candidates: z.array(z.record(z.string(), z.json())).max(2000).optional(),
        })
        .safeParse(body);
      if (!input.success) throw new HttpError(400, "Check extracted investment data.");
      if (containsCredentialField(input.data))
        throw new HttpError(
          400,
          "Credential values cannot be stored with investment extraction data.",
        );
      return withOwner(db, owner, async (client) => {
        const exists = await client.query(
          "SELECT 1 FROM panam.investment_imports WHERE id=$1 AND source_deleted_at IS NULL",
          [input.data.id],
        );
        if (!exists.rowCount) throw new HttpError(404, "Investment source not found.");
        if (input.data.metadata)
          await client.query("UPDATE panam.investment_imports SET metadata=$2 WHERE id=$1", [
            input.data.id,
            input.data.metadata,
          ]);
        if (input.data.candidates) {
          await client.query("DELETE FROM panam.investment_review_lines WHERE import_id=$1", [
            input.data.id,
          ]);
          const seen = new Set<string>();
          let ordinal = 0;
          for (const cand of input.data.candidates) {
            const fp = digest(
              JSON.stringify([
                cand.kind ?? null,
                cand.securityName ?? null,
                cand.isin ?? null,
                cand.date ?? cand.valuationDate ?? null,
                cand.quantity ?? null,
              ]),
            );
            if (seen.has(fp)) continue; // in-document duplicate
            seen.add(fp);
            await client.query(
              "INSERT INTO panam.investment_review_lines(owner_id,import_id,ordinal,kind,fingerprint,extracted) VALUES($1,$2,$3,$4,$5,$6)",
              [owner, input.data.id, ordinal++, normalizeKind(cand.kind), fp, cand],
            );
          }
        }
        return { saved: true };
      });
    },

    /** Read extraction text -> conservative domain candidates -> persist (no mutation of investments). */
    async parseAndStore(
      owner: string,
      id: string,
      text: string,
      investmentRows: readonly Investment[] = [],
    ) {
      const extraction = extractInvestmentDocument(text, investmentRows);
      return this.extract(
        owner,
        new Request("https://internal", {
          method: "POST",
          body: JSON.stringify({
            id,
            metadata: { ...extraction, candidates: undefined },
            candidates: extraction.candidates,
          }),
        }),
      ).then(() => extraction);
    },

    async list(owner: string, offset: number) {
      return withOwner(db, owner, async (client) => {
        const imports = await client.query(
          'SELECT id,source_name AS "sourceName",encode(sha256,\'hex\') AS sha256,metadata,source_deleted_at AS "sourceDeletedAt",created_at AS "createdAt" FROM panam.investment_imports ORDER BY created_at DESC LIMIT 20 OFFSET $1',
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
        return withOwner(db, owner, async (client) => {
          const source = (
            await client.query<{ attachment_id: string | null }>(
              "SELECT attachment_id FROM panam.investment_imports WHERE id=$1 FOR UPDATE",
              [input.id],
            )
          ).rows[0];
          if (!source) throw new HttpError(404, "Investment source not found.");
          const attachmentId = source.attachment_id;
          await client.query(
            "UPDATE panam.investment_imports SET source_deleted_at=coalesce(source_deleted_at,clock_timestamp()),attachment_id=NULL,source_bytes=NULL WHERE id=$1",
            [input.id],
          );
          if (attachmentId) {
            // only remove shared staged attachment after last active investment reference gone;
            // never remove a staged attachment still referenced by a statement import.
            const referenced = await client.query(
              "SELECT 1 FROM panam.investment_imports WHERE attachment_id=$1 AND source_deleted_at IS NULL LIMIT 1",
              [attachmentId],
            );
            const statementRef = await client.query(
              "SELECT 1 FROM panam.statement_imports WHERE attachment_id=$1 AND source_deleted_at IS NULL LIMIT 1",
              [attachmentId],
            );
            if (!referenced.rowCount && !statementRef.rowCount)
              await client.query("DELETE FROM panam.email_import_attachments WHERE id=$1", [
                attachmentId,
              ]);
          }
          // sha256, extracted evidence, decisions, links remain for dedup/audit.
          return { deleted: true };
        });

      if (input.operation === "ignore")
        return withOwner(db, owner, async (client) => {
          const ok = await client.query(
            "UPDATE panam.investment_review_lines SET decision='ignored' WHERE import_id=$1 AND id=ANY($2::uuid[]) AND decision IS NULL",
            [input.id, input.selected],
          );
          return { ignored: ok.rowCount ?? input.selected.length };
        });

      if (input.operation === "save")
        return withOwner(db, owner, async (client) => {
          const exists = await client.query("SELECT 1 FROM panam.investment_imports WHERE id=$1", [
            input.id,
          ]);
          if (!exists.rowCount) throw new HttpError(404, "Investment source not found.");
          if (input.lines) {
            // corrected candidate evidence by ordinal; never applies to investments here.
            for (const [ordinal, line] of input.lines.entries())
              await client.query(
                "UPDATE panam.investment_review_lines SET confirmed=$3 WHERE import_id=$1 AND ordinal=$2",
                [input.id, ordinal, line],
              );
          }
          return { saved: true };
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
              approveLine(client, owner, input.id, lineId, input.investmentMapping?.[lineId]),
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
  mappedInvestmentId?: string,
) {
  await lockWorkspace(client, owner);
  const row = (
    await client.query<{
      id: string;
      kind: string;
      extracted: unknown;
      confirmed: unknown;
      decision: string | null;
      investment_id: string | null;
    }>(
      "SELECT id,kind,extracted,confirmed,decision,investment_id FROM panam.investment_review_lines WHERE import_id=$1 AND id=$2 FOR UPDATE",
      [importId, lineId],
    )
  ).rows[0];
  if (!row) throw new HttpError(404, "Investment candidate not found.");
  // idempotent repeated/concurrent approval
  if (row.decision === "applied" && row.investment_id)
    return { id: lineId, status: "applied" as const, investmentId: row.investment_id };
  if (row.decision) throw new HttpError(409, "This candidate was ignored and cannot be applied.");

  const cand = (row.confirmed ?? row.extracted) as InvestmentCandidate & Record<string, unknown>;
  const kind = row.kind;

  // Only valuation updates / holding snapshots with explicit market value apply in B4.3a.
  // Investment transactions (purchase/sale) + cash-flow events are reviewable + flagged,
  // NOT silently applied to ledger; no inferred purchase history; no false cash flow.
  const marketValue = pickMoney(cand.marketValueMinor) ?? pickMoney(cand.amountMinor);
  if (kind === "investment-transaction" || kind === "cash-flow-event")
    throw new HttpError(
      422,
      "This candidate requires the existing contribution / cash-flow workflow; B4.3a does not auto-apply it.",
    );
  if (marketValue === null)
    throw new HttpError(422, "No explicit market value to apply; cannot fabricate valuation.");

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
    pickDate(cand.valuationDate) ?? pickDate(cand.date) ?? pickDate(cand.periodEnd);
  if (!isPaise(marketValue) || marketValue < 0)
    throw new HttpError(422, "Invalid valuation amount.");
  const updated = {
    ...(investment.data as Investment),
    currentValueMinor: marketValue,
    ...(valuationDate ? { lastValuationDate: valuationDate } : {}),
  };
  payloadSchema.shape.investments.element.parse(updated);

  const initial = await receipt(client);
  if (!initial) throw new HttpError(409, "Set up the cloud workspace before applying imports.");
  const checkpoint = await workspaceCheckpoint(client, initial.id);
  const commandId = randomUUID();
  const changes: Change[] = [{ store: "investments", id: investmentId, row: { ...updated } }];
  await commitWorkspaceCommand(
    client,
    owner,
    checkpoint,
    commandId,
    digest(JSON.stringify([importId, lineId, updated])),
    changes,
    Buffer.byteLength(JSON.stringify(changes)),
  );
  await client.query(
    "UPDATE panam.investment_review_lines SET decision='applied',investment_id=$3,confirmed=$4 WHERE import_id=$1 AND id=$2",
    [importId, lineId, investmentId, cand],
  );
  // valuation update is NOT income/expense; no transaction/occurrence created.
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
