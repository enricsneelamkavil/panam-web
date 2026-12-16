import { randomUUID } from "node:crypto";
import { GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";

import type { FinancialImportEvidence } from "../src/domain/models/entities";
import { isLocalDate } from "../src/domain/dates";
import { payloadSchema } from "../src/data/backup/v2";

import { sortedStringify } from "../src/data/backup/json";
import { portableSettings } from "../src/data/settings-boundary";
import {
  changeSchema,
  checkpointSchema,
  commandSchema,
  supportTables,
  syncTables,
  type Change,
} from "../src/data/cloud/sync";
import { support, WORKSPACE_LIMIT, workspaceTables } from "../src/data/cloud/workspace";
import { HttpError } from "./auth";
import { withOwner } from "./db";
import { assertTransferCommand } from "./investment-transfers";
import { assertDisposalCommand, assertDisposalRelationships } from "./investment-disposals";
import { assertDistributionCommand, assertDistributionRelationships } from "./investment-distributions";
import { assertPurchaseCommand, assertPurchaseLotsPreserved, assertPurchaseRelationships } from "./investment-purchases";
import {
  decode,
  digest,
  encode,
  insert,
  lockWorkspace,
  parseArtwork,
  readBoundedJson,
  receipt,
  workspaceCheckpoint,
  type Storage,
} from "./workspace";

function validateChanges(changes: Change[]) {
  const seen = new Set<string>();
  for (const change of changes) {
    const { store, id, row } = change;
    const key = JSON.stringify([store, id]);
    if (seen.has(key)) throw new Error("Duplicate change.");
    seen.add(key);
    if (store === "jobRuns") continue; // Legacy request identity is retained, with no job effects.
    if (store === "settings" && (id !== "app" || row === null))
      throw new Error("Invalid settings change.");
    if (row === null) continue;
    const codec =
      store === "settings"
        ? payloadSchema.shape.settings
        : store in supportTables
          ? support.shape[store as keyof typeof supportTables].element
          : payloadSchema.shape[store as keyof typeof workspaceTables].element;
    codec.parse(row);
    if (row.id !== id) throw new Error("Change ID does not match its record.");
    for (const [field, value] of Object.entries(row)) {
      if (
        (field === "date" || field.endsWith("Date")) &&
        (typeof value !== "string" || !isLocalDate(value))
      )
        throw new Error("Invalid calendar date.");
    }
  }
}

type ArtworkTransform = (value: string) => Promise<string>;

async function mapArtwork(change: Change, transform: ArtworkTransform): Promise<Change> {
  if (!change.row) return change;
  const row = { ...change.row };
  if (change.store === "accounts") {
    for (const field of ["logoImage", "cardArtwork"])
      if (typeof row[field] === "string") row[field] = await transform(row[field]);
  }
  if (change.store === "settings" && row.upiLogos && typeof row.upiLogos === "object") {
    row.upiLogos = Object.fromEntries(
      await Promise.all(
        Object.entries(row.upiLogos).map(async ([key, value]) => [
          key,
          await transform(String(value)),
        ]),
      ),
    );
  }
  return { ...change, row };
}

function artworkWriter(client: PoolClient, storage: Storage, owner: string) {
  const saved = new Map<string, Promise<string>>();
  async function put(objectKey: string, image: ReturnType<typeof parseArtwork>) {
    const existing = await client.query<{ id: string }>(
      "SELECT id FROM panam.objects WHERE owner_id=$1 AND object_key=$2 AND status='ready'",
      [owner, objectKey],
    );
    if (existing.rows[0]) return existing.rows[0].id;
    // B5.4b per-owner artwork quota (under caller lockWorkspace; no schema; no ledger effect; no double-count shared)
    const { assertStorageQuota } = await import("./storage-quota");
    await assertStorageQuota(client, owner, { artworkBytes: image.bytes.length });
    const id = randomUUID();
    await storage.client.send(
      new PutObjectCommand({
        Bucket: storage.bucket,
        Key: objectKey,
        Body: image.bytes,
        ContentType: image.mime,
      }),
    );
    await client.query(
      `INSERT INTO panam.objects (owner_id,id,object_key,sha256,byte_length,mime_type,purpose,status)
       VALUES ($1,$2,$3,decode($4,'hex'),$5,$6,'artwork','ready')`,
      [owner, id, objectKey, image.hash, image.bytes.length, image.mime],
    );
    return id;
  }
  return (value: string) => {
    const image = parseArtwork(value);
    const key = `${owner}/sync/${image.hash}.${image.mime.split("/")[1]}`;
    const result = saved.get(key) ?? put(key, image);
    saved.set(key, result);
    return result;
  };
}

function artworkReader(client: PoolClient, storage: Storage, owner: string) {
  const downloaded = new Map<string, Promise<string>>();
  async function get(id: string) {
    const result = await client.query<{
      object_key: string;
      hash: string;
      mime_type: string;
      byte_length: string;
    }>(
      `SELECT object_key, encode(sha256,'hex') AS hash, mime_type, byte_length
       FROM panam.objects WHERE owner_id=$1 AND id=$2 AND status='ready' AND purpose='artwork'`,
      [owner, id],
    );
    const item = result.rows[0];
    if (!item) throw new Error("Missing sync artwork.");
    const response = await storage.client.send(
      new GetObjectCommand({
        Bucket: storage.bucket,
        Key: item.object_key,
      }),
    );
    const length = Number(item.byte_length);
    if (!response.Body || response.ContentLength !== length || length > 400_000)
      throw new Error("Sync artwork length mismatch.");
    const bytes = Buffer.from(await response.Body.transformToByteArray());
    if (bytes.length !== length || digest(bytes) !== item.hash)
      throw new Error("Sync artwork checksum mismatch.");
    return `data:${item.mime_type};base64,${bytes.toString("base64")}`;
  }
  return (id: string) => {
    const result = downloaded.get(id) ?? get(id);
    downloaded.set(id, result);
    return result;
  };
}

async function applyChange(client: PoolClient, owner: string, revision: number, change: Change) {
  const { store, id, row } = change;
  if (store === "jobRuns") throw new Error("Device jobs cannot be synchronized.");
  const table = syncTables[store];
  const key = [owner, id];
  const existing = await client.query<{ old: Record<string, unknown> }>(
    `SELECT to_jsonb(t) AS old FROM panam.${table} t WHERE owner_id=$1 AND id=$2`,
    key,
  );
  const previous = existing.rows[0]?.old;
  if (store === "investments" && previous) assertPurchaseLotsPreserved(previous, row);
  if (row) {
    const tombstone = await client.query(
      "SELECT 1 FROM panam.sync_tombstones WHERE owner_id=$1 AND store=$2 AND id=$3",
      [owner, store, id],
    );
    if ((previous?.deleted_at_ms != null && row.deletedAt === undefined) || tombstone.rowCount)
      throw new HttpError(422, "This record was deleted.");
  }

  if (store === "transactions")
    await client.query(
      "DELETE FROM panam.transaction_payment_methods WHERE owner_id=$1 AND transaction_id=$2",
      key,
    );
  if (store === "accounts")
    await client.query(
      "DELETE FROM panam.account_artwork WHERE owner_id=$1 AND account_id=$2",
      key,
    );
  if (store === "settings")
    await client.query("DELETE FROM panam.upi_logos WHERE owner_id=$1", [owner]);

  if (!row) {
    await client.query(`DELETE FROM panam.${table} WHERE owner_id=$1 AND id=$2`, key);
    await client.query(
      `INSERT INTO panam.sync_tombstones (owner_id,store,id,sequence)
       VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`,
      [owner, store, id, revision],
    );
    return;
  }

  // NULL out fields removed from an existing record. Keep server-managed fields out of the patch.
  const managed = new Set([
    "owner_id",
    "id",
    "revision",
    "fetch_run_id",
    "payload_version",
    "lease_until",
  ]);
  const fields: Record<string, unknown> = Object.fromEntries(
    Object.keys(previous ?? {})
      .filter((key) => !managed.has(key))
      .map((key) => [key, null]),
  );
  Object.assign(fields, encode(row));
  if (store in workspaceTables || store === "settings") fields.revision = revision;
  delete fields.additional_payment_methods;
  delete fields.logo_image;
  delete fields.card_artwork;
  delete fields.upi_logos;
  if (store === "transactions")
    fields.has_additional_payment_methods = row.additionalPaymentMethods !== undefined;
  if (store === "settings") fields.has_upi_logos = row.upiLogos !== undefined;
  await insert(client, table, owner, [fields], true);

  if (store === "transactions" && Array.isArray(row.additionalPaymentMethods)) {
    await insert(
      client,
      "transaction_payment_methods",
      owner,
      row.additionalPaymentMethods.map((method, ordinal) => ({
        ...encode(method as object),
        transaction_id: id,
        ordinal,
      })),
    );
  }
  if (store === "accounts") {
    const artworks = [
      { account_id: id, role: "logo", object_id: row.logoImage },
      { account_id: id, role: "card", object_id: row.cardArtwork },
    ].filter((item) => typeof item.object_id === "string");
    await insert(client, "account_artwork", owner, artworks);
  }
  if (store === "settings" && row.upiLogos && typeof row.upiLogos === "object")
    await insert(
      client,
      "upi_logos",
      owner,
      Object.entries(row.upiLogos).map(([app_key, object_id]) => ({ app_key, object_id })),
    );
}

async function loadAccountTypes(
  client: PoolClient,
  owner: string,
): Promise<Map<string, string>> {
  const { rows } = await client.query<{ id: string; type: string }>(
    "SELECT id, type FROM panam.accounts WHERE owner_id=$1",
    [owner],
  );
  return new Map(rows.map((row) => [row.id, row.type]));
}

/** CC2-B: validate shared credit-limit group changes within a sync command. */
async function assertCreditLimitGroupChanges(
  client: PoolClient,
  owner: string,
  changes: Change[],
  accountTypes: Map<string, string>,
  sameCommandAccounts: Map<string, string>,
): Promise<void> {
  const groupIds = new Set<string>();
  for (const change of changes) {
    if (change.store === "creditLimitGroups") {
      if (change.row) {
        const { creditLimitMinor } = change.row as { creditLimitMinor?: unknown };
        if (
          typeof creditLimitMinor !== "number" ||
          !Number.isSafeInteger(creditLimitMinor) ||
          creditLimitMinor < 0
        ) {
          throw new HttpError(422, "A credit-limit group limit must be a non-negative whole number.");
        }
        groupIds.add(change.id);
      }
    }
    if (change.store === "accounts" && change.row) {
      const gid = (change.row as { creditLimitGroupId?: string }).creditLimitGroupId;
      if (gid !== undefined && gid !== null) {
        groupIds.add(gid);
        const type =
          sameCommandAccounts.get(change.id) ?? accountTypes.get(change.id);
        if (type !== "creditCard") {
          throw new HttpError(
            422,
            "Only credit cards can belong to a shared credit-limit group.",
          );
        }
      }
    }
  }

  // Referenced groups must exist and belong to this owner (same-owner integrity).
  if (groupIds.size > 0) {
    const { rows } = await client.query<{ id: string }>(
      "SELECT id FROM panam.credit_limit_groups WHERE owner_id=$1 AND id=ANY($2::text[]) AND deleted_at_ms IS NULL",
      [owner, [...groupIds]],
    );
    const existing = new Set(rows.map((row) => row.id));
    for (const gid of groupIds) {
      if (!existing.has(gid)) {
        throw new HttpError(422, "A credit-limit group reference is missing.");
      }
    }
  }
}

/** CC2-B: remove groups that lost all members (no empty groups may persist). */
async function removeEmptyCreditLimitGroups(
  client: PoolClient,
  owner: string,
): Promise<void> {
  const { rows: empty } = await client.query<{ id: string; revision: number }>(
    `SELECT g.id, g.revision FROM panam.credit_limit_groups g
     WHERE g.owner_id=$1 AND g.deleted_at_ms IS NULL
       AND NOT EXISTS (
         SELECT 1 FROM panam.accounts a
         WHERE a.owner_id=$1 AND a.credit_limit_group_id=g.id AND a.deleted_at_ms IS NULL
       )`,
    [owner],
  );
  for (const group of empty) {
    await client.query(
      "DELETE FROM panam.credit_limit_groups WHERE owner_id=$1 AND id=$2",
      [owner, group.id],
    );
    await client.query(
      "INSERT INTO panam.sync_tombstones (owner_id,store,id,sequence) VALUES ($1,'creditLimitGroups',$2,$3) ON CONFLICT DO NOTHING",
      [owner, group.id, group.revision],
    );
  }
}

function storedMappings(raw: unknown): { sourceKey: string; targetAccountId: string }[] {
  const mappings = Array.isArray(raw) ? raw : [];
  return mappings
    .filter((m): m is { sourceKey: string; targetAccountId: string } => {
      return (
        typeof m === "object" &&
        m !== null &&
        typeof (m as { sourceKey?: unknown }).sourceKey === "string" &&
        typeof (m as { targetAccountId?: unknown }).targetAccountId === "string"
      );
    })
    .map((m) => ({ sourceKey: m.sourceKey, targetAccountId: m.targetAccountId }));
}

/**
 * Authorize confirmed mapping targets at the backend boundary (FI2.6 / FI2.7). Only
 * mappings that are new or changed relative to the stored settings row are validated, so
 * unrelated settings changes are not blocked by a pre-existing stale mapping. Targets may
 * be accounts that exist in the database or accounts created in the same operation.
 *
 * Applies to both `accountMappings` (FI2.6, statement-source identity) and
 * `paymentMappings` (FI2.7, payment-identity) -- distinct settings keys, same validation.
 */
function assertSettingsMappingsAuthorized(
  nextMappings: unknown,
  previousMappings: { sourceKey: string; targetAccountId: string }[],
  accountTypes: Map<string, string>,
  sameCommandAccounts: Map<string, string>,
): void {
  if (!Array.isArray(nextMappings)) return;
  const before = new Map(previousMappings.map((m) => [m.sourceKey, m.targetAccountId]));
  const allTargets = new Map([...accountTypes, ...sameCommandAccounts]);
  for (const mapping of nextMappings) {
    if (
      typeof mapping !== "object" ||
      mapping === null ||
      typeof (mapping as { sourceKey?: unknown }).sourceKey !== "string" ||
      typeof (mapping as { targetAccountId?: unknown }).targetAccountId !== "string"
    )
      continue; // structure is enforced by validateChanges / the settings schema
    const m = mapping as { sourceKey: string; targetAccountId: string };
    const beforeTarget = before.get(m.sourceKey);
    if (beforeTarget !== undefined && beforeTarget === m.targetAccountId) continue; // unchanged
    const targetType = allTargets.get(m.targetAccountId);
    if (targetType === undefined)
      throw new HttpError(422, "A mapping references a missing target account.");
    const mappingType = (mapping as { accountType?: unknown }).accountType;
    if (typeof mappingType !== "string" || targetType !== mappingType)
      throw new HttpError(422, "A mapping targets an incompatible account type.");
  }
}

/** Publish already-validated postimages under the caller's workspace lock and SQL transaction. */
export async function commitWorkspaceCommand(
  client: PoolClient,
  owner: string,
  current: z.infer<typeof checkpointSchema>,
  commandId: string,
  hash: string,
  changes: Change[],
  bytes: number,
) {
  await assertTransferCommand(client, owner, changes);
  const checkPurchases = await assertPurchaseCommand(client, owner, changes);
  const checkDisposals = await assertDisposalCommand(client, owner, changes);
  const checkDistributions = await assertDistributionCommand(client, owner, changes);
  const accountTypes = await loadAccountTypes(client, owner);
  const sameCommandAccounts = new Map<string, string>();
  for (const change of changes) {
    if (change.store === "accounts" && change.row)
      sameCommandAccounts.set(change.id, String(change.row.type));
  }
  for (const change of changes) {
    if (change.store !== "settings" || !change.row || change.id !== "app") continue;
    const previous = await client.query<{
      account_mappings?: unknown;
      payment_mappings?: unknown;
    }>(
      "SELECT account_mappings, payment_mappings FROM panam.settings WHERE owner_id=$1 AND id='app'",
      [owner],
    );
    const prev = previous.rows[0];
    assertSettingsMappingsAuthorized(
      (change.row as { accountMappings?: unknown }).accountMappings,
      storedMappings(prev?.account_mappings),
      accountTypes,
      sameCommandAccounts,
    );
    assertSettingsMappingsAuthorized(
      (change.row as { paymentMappings?: unknown }).paymentMappings,
      storedMappings(prev?.payment_mappings),
      accountTypes,
      sameCommandAccounts,
    );
  }
  // CC2-B: validate shared credit-limit group membership integrity before writes.
  await assertCreditLimitGroupChanges(
    client,
    owner,
    changes,
    accountTypes,
    sameCommandAccounts,
  );
  const next = { ...current, revision: current.revision + 1 };
  for (const change of [...changes].sort(
    (a, b) => Number(a.store === "accounts") - Number(b.store === "accounts"),
  ))
    await applyChange(client, owner, next.revision, change);
  // CC2-B: a group that lost all members is removed atomically (no empty groups).
  await removeEmptyCreditLimitGroups(client, owner);
  await client.query("SET CONSTRAINTS ALL IMMEDIATE");
  if (checkPurchases) await assertPurchaseRelationships(client, owner);
  if (checkDisposals) await assertDisposalRelationships(client, owner);
  if (checkDistributions) await assertDistributionRelationships(client, owner);
  return publishWorkspaceCommand(client, owner, next, commandId, hash, changes, bytes);
}

/** Publish the receipt and ordered postimages inside the same SQL transaction as the command. */
async function publishWorkspaceCommand(
  client: PoolClient,
  owner: string,
  next: z.infer<typeof checkpointSchema>,
  commandId: string,
  hash: string,
  changes: Change[],
  bytes: number,
) {
  await client.query(
    `INSERT INTO panam.owner_sync_state (owner_id,epoch,sequence) VALUES ($1,$2,$3)
     ON CONFLICT (owner_id) DO UPDATE SET sequence=EXCLUDED.sequence`,
    [owner, next.epoch, next.revision],
  );
  await client.query(
    "INSERT INTO panam.sync_changes (owner_id,sequence,changes) VALUES ($1,$2,$3)",
    [owner, next.revision, JSON.stringify({ changes, bytes })],
  );
  const result = { acknowledged: next };
  await client.query(
    "INSERT INTO panam.command_receipts (owner_id,id,request_sha256,sequence,result) VALUES ($1,$2,decode($3,'hex'),$4,$5)",
    [owner, commandId, hash, next.revision, result],
  );
  return result;
}

export async function checkImportApprovalReceipt(
  client: PoolClient,
  owner: string,
  commandId: string,
  hash: string,
  retry: boolean,
) {
  const {
    rows: [previous],
  } = await client.query<{ hash: string }>(
    "SELECT encode(request_sha256,'hex') AS hash FROM panam.command_receipts WHERE owner_id=$1 AND id=$2",
    [owner, commandId],
  );
  if (previous && (!retry || previous.hash !== hash))
    throw new HttpError(409, "This source already has a different approval decision.");
}

export async function commitImportEvidenceLink(
  client: PoolClient,
  owner: string,
  transactionId: string,
  commandId: string,
  hash: string,
  evidence: FinancialImportEvidence,
) {
  const initial = await receipt(client);
  if (!initial) throw new HttpError(409, "Set up the cloud workspace before approving imports.");
  const current = await workspaceCheckpoint(client, initial.id);

  // Change only provenance. The transaction revision used for financial matching
  // stays stable when another independent source links to the same entry.
  const {
    rows: [updated],
  } = await client.query<{ row: Record<string, unknown> }>(
    `UPDATE panam.transactions t SET financial_import_evidence =
       coalesce(t.financial_import_evidence, '[]'::jsonb) || $3::jsonb
     WHERE t.owner_id=$1 AND t.id=$2 AND t.deleted_at_ms IS NULL
     RETURNING to_jsonb(t) AS row`,
    [owner, transactionId, JSON.stringify([evidence])],
  );
  if (!updated)
    throw new HttpError(409, "The selected transaction is no longer eligible for this source.");
  const row = decode(updated.row, ["has_additional_payment_methods"]);
  if (updated.row.has_additional_payment_methods) {
    const methods = await client.query<{ row: Record<string, unknown> }>(
      `SELECT to_jsonb(m) AS row FROM panam.transaction_payment_methods m
       WHERE owner_id=$1 AND transaction_id=$2 ORDER BY ordinal`,
      [owner, transactionId],
    );
    row.additionalPaymentMethods = methods.rows.map((method) =>
      decode(method.row, ["transaction_id", "ordinal"]),
    );
  }
  payloadSchema.shape.transactions.element.parse(row);
  const changes = [changeSchema.parse({ store: "transactions", id: transactionId, row })];
  return publishWorkspaceCommand(
    client,
    owner,
    { ...current, revision: current.revision + 1 },
    commandId,
    hash,
    changes,
    Buffer.byteLength(JSON.stringify(changes)),
  );
}

/** An older client can still send a locally approved statement and its ledger effects.
 * Once authenticated imports have booked for this owner, the old command cannot
 * establish whether it is a separate movement. Keep it for explicit sync review. */
async function rejectLegacyStatementApproval(client: PoolClient, owner: string, changes: Change[]) {
  const batches = new Set<string>();
  for (const { store, row } of changes) {
    if (store !== "importCandidates" || row?.status !== "accepted") continue;
    const { payload, batchId } = row;
    if (
      typeof batchId === "string" && payload && typeof payload === "object" &&
      "approvedTransactionId" in payload && typeof payload.approvedTransactionId === "string"
    ) batches.add(batchId);
  }
  if (!batches.size) return false;

  const includesStatementBatch = changes.some(({ store, id, row }) =>
    store === "importBatches" && batches.has(id) && row?.kind === "statement",
  );
  if (!includesStatementBatch && !(await client.query(
    "SELECT 1 FROM panam.import_batches WHERE owner_id=$1 AND id=ANY($2::text[]) AND kind='statement' LIMIT 1",
    [owner, [...batches]],
  )).rowCount) return false;

  const { rows: [row] } = await client.query<{ used: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM panam.statement_review_lines WHERE owner_id=$1 AND decision='imported')
         OR EXISTS (SELECT 1 FROM panam.transaction_email_reviews WHERE owner_id=$1 AND decision='imported')
         OR EXISTS (SELECT 1 FROM panam.transactions WHERE owner_id=$1 AND financial_import_evidence <> '[]'::jsonb)
      AS used`,
    [owner],
  );
  return row?.used === true;
}

export function syncService(db: Pool, storage: Storage) {
  return {
    async push(owner: string, request: Request) {
      const input = commandSchema.safeParse(await readBoundedJson(request));
      if (!input.success) throw new HttpError(400, "Invalid sync command.");
      const command = input.data;
      try {
        validateChanges(command.changes);
      } catch {
        throw new HttpError(400, "Invalid sync record.");
      }
      const hash = digest(sortedStringify(command));
      return withOwner(db, owner, async (client) => {
        await lockWorkspace(client, owner);
        const initial = await receipt(client);
        if (!initial) throw new HttpError(404, "No cloud workspace has been migrated.");
        const current = await workspaceCheckpoint(client, initial.id);
        const duplicate = await client.query<{ hash: string; result: unknown }>(
          `SELECT encode(request_sha256,'hex') AS hash, result FROM panam.command_receipts
           WHERE owner_id=$1 AND id=$2`,
          [owner, command.id],
        );
        const received = duplicate.rows[0];
        if (received) {
          if (received.hash !== hash) throw new HttpError(422, "Sync command ID was already used.");
          return received.result;
        }
        if (await rejectLegacyStatementApproval(client, owner, command.changes))
          return { conflict: current, statementApprovalRejected: true };
        if (current.epoch !== command.base.epoch || current.revision !== command.base.revision)
          return { conflict: current };

        for (const change of command.changes) {
          if (change.store !== "transactions" || !change.row) continue;
          const {
            rows: [previous],
          } = await client.query<{ financial_import_evidence: unknown }>(
            "SELECT financial_import_evidence FROM panam.transactions WHERE owner_id=$1 AND id=$2",
            [owner, change.id],
          );
          if (
            sortedStringify(previous?.financial_import_evidence ?? null) !==
            sortedStringify(change.row.financialImportEvidence ?? null)
          )
            throw new HttpError(
              422,
              "Approved financial import evidence cannot be changed by synchronization.",
            );
        }

        const saveImage = artworkWriter(client, storage, owner);
        const changes: Change[] = [];
        for (const change of command.changes) {
          if (change.store === "jobRuns") continue;
          const row =
            change.store === "settings"
              ? portableSettings(payloadSchema.shape.settings.parse(change.row))
              : change.row;
          changes.push(await mapArtwork({ ...change, row }, saveImage));
        }
        return commitWorkspaceCommand(
          client,
          owner,
          current,
          command.id,
          hash,
          changes,
          Buffer.byteLength(JSON.stringify(command)),
        );
      }).catch(async (error: unknown) => {
        if (error instanceof HttpError && error.message === "This record was deleted.") {
          return withOwner(db, owner, async (client) => {
            const initial = await receipt(client);
            if (!initial) throw error;
            return { conflict: await workspaceCheckpoint(client, initial.id) };
          });
        }
        if (
          error instanceof Error &&
          "code" in error &&
          typeof error.code === "string" &&
          /^(22|23)\d{3}$/.test(error.code)
        )
          throw new HttpError(422, "Sync changes violate workspace constraints.");
        throw error;
      });
    },
    async pull(owner: string, url: URL) {
      const query = checkpointSchema.safeParse({
        epoch: url.searchParams.get("epoch"),
        revision: z
          .string()
          .regex(/^\d+$/)
          .transform(Number)
          .safeParse(url.searchParams.get("after")).data,
      });
      if (!query.success) throw new HttpError(400, "Invalid sync cursor.");
      const after = query.data;
      return withOwner(db, owner, async (client) => {
        const initial = await receipt(client);
        if (!initial) throw new HttpError(404, "No cloud workspace has been migrated.");
        const current = await workspaceCheckpoint(client, initial.id);
        if (after.epoch !== current.epoch || after.revision > current.revision)
          return { conflict: current };
        const entries = await client.query<{
          sequence: string;
          changes: { changes: Change[]; bytes: number };
        }>(
          `SELECT sequence, changes FROM panam.sync_changes
           WHERE owner_id=$1 AND sequence>$2 AND sequence<=$3 ORDER BY sequence LIMIT 9`,
          [owner, after.revision, current.revision],
        );
        if (
          after.revision < current.revision &&
          Number(entries.rows[0]?.sequence) !== after.revision + 1
        )
          return { conflict: current };
        let bytes = 0;
        const commits = [];
        const readImage = artworkReader(client, storage, owner);
        for (const entry of entries.rows) {
          if (
            commits.length >= 8 ||
            (commits.length && bytes + entry.changes.bytes > WORKSPACE_LIMIT)
          )
            break;
          bytes += entry.changes.bytes;
          const changes = [];
          for (const change of entry.changes.changes) {
            if (change.store === "jobRuns") continue;
            const decoded = await mapArtwork(change, readImage);
            const row =
              decoded.store === "settings"
                ? portableSettings(payloadSchema.shape.settings.parse(decoded.row))
                : decoded.row;
            changes.push({ ...decoded, row });
          }
          commits.push({ revision: Number(entry.sequence), changes });
        }
        return {
          epoch: current.epoch,
          commits,
          more: (commits.at(-1)?.revision ?? after.revision) < current.revision,
        };
      });
    },
  };
}
