import { createHash, randomUUID } from "node:crypto";
import { GetObjectCommand, PutObjectCommand, type S3Client } from "@aws-sdk/client-s3";
import type { Pool, PoolClient } from "pg";

import {
  ownerWorkspace,
  validateWorkspace,
  workspaceReport,
  workspaceTables,
  workspaceText,
  WORKSPACE_LIMIT,
  type Workspace,
} from "../src/data/cloud/workspace";
import { sortedStringify } from "../src/data/backup/json";
import { HttpError } from "./auth";
import { withOwner } from "./db";

import { supportTables, type Checkpoint } from "../src/data/cloud/sync";

type Row = Record<string, unknown>;
type Artwork = { hash: string; mime: string; bytes: Buffer };
export const digest = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");

function sqlKey(key: string) {
  const name = key
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase();
  return /(?:At|^at)$/.test(key) ? name + "_ms" : name;
}

export function encode(row: object) {
  return Object.fromEntries(Object.entries(row).map(([key, value]) => [sqlKey(key), value]));
}

export function decode(row: Row, omit: readonly string[] = []): Row {
  return Object.fromEntries(
    Object.entries(row)
      .filter(
        ([key, value]) =>
          (value !== null || key === "payload") && !["owner_id", "revision", ...omit].includes(key),
      )
      .map(([key, value]) => [
        key === "known_upi_apps"
          ? "knownUPIApps"
          : key
              .replace(/_ms$/, "")
              .replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase()),
        value,
      ]),
  );
}

export async function insert(
  client: PoolClient,
  table: string,
  owner: string,
  rows: Row[],
  upsert = false,
) {
  if (!rows.length) return;
  const records = rows.map((row) => ({ ...row, owner_id: owner }));
  const columns = [...new Set(records.flatMap(Object.keys))];
  if (![table, ...columns].every((key) => /^[a-z_]+$/.test(key) || /^[a-z_]+[0-9]+$/.test(key))) {
    throw new Error("Invalid workspace column mapping.");
  }
  const fields = columns.map((key) => {
    if (table === "import_candidates" && key === "payload") return "entry.value->'payload'";
    return `rec."${key}"`;
  });
  const updates = columns.filter((key) => key !== "id" && key !== "owner_id");
  const conflict = upsert
    ? `ON CONFLICT (owner_id${table === "settings" ? "" : ", id"}) DO UPDATE SET
       ${updates.map((key) => `"${key}" = EXCLUDED."${key}"`).join(", ")}`
    : "";
  await client.query(
    `INSERT INTO panam.${table} (${columns.map((name) => `"${name}"`).join(", ")})
     SELECT ${fields.join(", ")} FROM jsonb_array_elements($1::jsonb) AS entry(value)
     CROSS JOIN LATERAL jsonb_populate_record(NULL::panam.${table}, entry.value) AS rec ${conflict}`,
    [JSON.stringify(records)],
  );
}

async function rows(client: PoolClient, table: string) {
  const { rows } = await client.query<{ data: Row }>(
    `SELECT to_jsonb(t) AS data FROM panam.${table} t`,
  );
  return rows.map(({ data }) => data);
}

export function parseArtwork(value: string): Artwork {
  const items = /^data:(image\/(?:png|webp));base64,(.+)$/.exec(value);
  if (!items) throw new HttpError(400, "Artwork has an invalid type.");
  const bytes = Buffer.from(items[2]!, "base64");
  const png = bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"));
  const webp =
    bytes.subarray(0, 4).toString() === "RIFF" && bytes.subarray(8, 12).toString() === "WEBP";
  if (bytes.toString("base64") !== items[2] || (items[1] === "image/png" ? !png : !webp)) {
    throw new HttpError(400, "Artwork does not match its declared image type.");
  }
  return { hash: digest(bytes), mime: items[1]!, bytes };
}

export async function readBoundedBody(request: Request, limit: number) {
  const reader = request.body?.getReader();
  if (!reader) throw new HttpError(400, "Workspace snapshot is required.");
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      bytes += next.value.byteLength;
      if (bytes > limit) throw new HttpError(413, "Request exceeds the allowed size.");
      chunks.push(next.value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return Buffer.concat(chunks);
}

export async function readBoundedJson(request: Request): Promise<unknown> {
  const contentType = request.headers.get("content-type")?.split(";")[0]?.trim();
  if (contentType !== "application/json") throw new HttpError(415, "Send a JSON workspace.");
  const body = await readBoundedBody(request, WORKSPACE_LIMIT);
  try {
    return JSON.parse(body.toString("utf8"));
  } catch {
    throw new HttpError(400, "Invalid workspace JSON.");
  }
}

export async function readWorkspaceInput(request: Request) {
  const input = await readBoundedJson(request);
  try {
    return validateWorkspace(input);
  } catch (error) {
    const message =
      error instanceof Error &&
      /^(Backup file|A transaction|An import|Invalid calendar|Duplicate workspace)/.test(
        error.message,
      )
        ? error.message
        : "Workspace snapshot has invalid fields.";
    throw new HttpError(400, message);
  }
}

export async function receipt(client: PoolClient) {
  const result = await client.query<{ id: string; digest: string }>(
    "SELECT id, encode(payload_sha256, 'hex') AS digest FROM panam.migration_runs WHERE status='initial_committed'",
  );
  return result.rows[0] ?? null;
}

export type Storage = { client: S3Client; bucket: string };

async function load(client: PoolClient, storage: Storage, expected?: string) {
  const backup: Row = {};
  for (const [key, table] of Object.entries(workspaceTables))
    backup[key] = (await rows(client, table)).map((row) =>
      decode(row, ["has_additional_payment_methods"]),
    );
  const methods = await rows(client, "transaction_payment_methods");
  const grouped = new Map<unknown, Row[]>();
  for (const row of methods) {
    const group = grouped.get(row.transaction_id) ?? [];
    group.push(row);
    grouped.set(row.transaction_id, group);
  }
  const hasMethods = new Set(
    (
      await client.query<{ id: string }>(
        "SELECT id FROM panam.transactions WHERE has_additional_payment_methods",
      )
    ).rows.map((row) => row.id),
  );
  for (const row of backup.transactions as Row[])
    if (hasMethods.has(row.id as string)) {
      row.additionalPaymentMethods = (grouped.get(row.id) ?? [])
        .sort((a, b) => Number(a.ordinal) - Number(b.ordinal))
        .map((method) => decode(method, ["transaction_id", "ordinal"]));
    }

  const settings = (await rows(client, "settings"))[0];
  if (!settings) throw new Error("Cloud workspace settings are missing.");
  const restoredSettings = decode(settings, ["has_upi_logos"]);
  const media = await client.query<{
    id: string;
    object_key: string;
    hash: string;
    mime_type: string;
    byte_length: string;
  }>(
    `SELECT id, object_key, encode(sha256,'hex') AS hash, mime_type, byte_length
     FROM panam.objects WHERE status = 'ready' AND (
       id IN (SELECT object_id FROM panam.account_artwork) OR id IN (SELECT object_id FROM panam.upi_logos)
     )`,
  );
  const artwork = new Map<string, string>();
  for (const item of media.rows) {
    const response = await storage.client.send(
      new GetObjectCommand({ Bucket: storage.bucket, Key: item.object_key }),
    );
    if (
      !response.Body ||
      response.ContentLength !== Number(item.byte_length) ||
      response.ContentLength > 400_000
    ) {
      throw new Error("Cloud artwork length mismatch.");
    }
    const bytes = Buffer.from(await response.Body.transformToByteArray());
    if (bytes.length !== response.ContentLength || digest(bytes) !== item.hash)
      throw new Error("Cloud artwork checksum mismatch.");
    artwork.set(item.id, `data:${item.mime_type};base64,${bytes.toString("base64")}`);
  }
  const accountMap = new Map((backup.accounts as Row[]).map((row) => [row.id, row]));
  for (const item of await rows(client, "account_artwork")) {
    const account = accountMap.get(item.account_id);
    const image = artwork.get(item.object_id as string);
    if (!account || !image) throw new Error("Cloud account artwork is missing.");
    account[item.role === "logo" ? "logoImage" : "cardArtwork"] = image;
  }
  if (settings.has_upi_logos) {
    restoredSettings.upiLogos = Object.fromEntries(
      (await rows(client, "upi_logos")).map((item) => {
        const image = artwork.get(item.object_id as string);
        if (!image) throw new Error("Cloud UPI artwork is missing.");
        return [item.app_key, image];
      }),
    );
  }
  backup.settings = restoredSettings;
  const supporting: Row = {};
  // Read legacy job rows only when needed to verify an immutable revision-zero receipt.
  supporting.jobRuns = [];
  for (const [key, table] of Object.entries(supportTables))
    supporting[key] = (await rows(client, table)).map((row) =>
      decode(row, ["fetch_run_id", "payload_version", "lease_until"]),
    );
  const workspace = validateWorkspace({ version: 1, backup, ...supporting });
  if (expected !== undefined && digest(workspaceText(workspace)) !== expected) {
    const jobRuns = (await rows(client, "job_runs")).map((row) => decode(row));
    const legacy = validateWorkspace({ ...workspace, jobRuns });
    if (digest(workspaceText(legacy, true)) !== expected && digest(sortedStringify(legacy)) !== expected)
      throw new Error("Cloud workspace reconciliation failed.");
  }
  return ownerWorkspace(workspace);
}

// The migration receipt is the epoch. Revision zero is the verified initial copy.
export async function workspaceCheckpoint(client: PoolClient, epoch: string): Promise<Checkpoint> {
  const result = await client.query<{ epoch: string; sequence: string }>(
    "SELECT epoch, sequence FROM panam.owner_sync_state",
  );
  const state = result.rows[0];
  return state ? { epoch: state.epoch, revision: Number(state.sequence) } : { epoch, revision: 0 };
}

export function lockWorkspace(client: PoolClient, owner: string) {
  return client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 204209))", [owner]);
}

export async function publishWorkspace(
  client: PoolClient,
  storage: Storage,
  owner: string,
  workspace: Workspace,
) {
  workspace = ownerWorkspace(workspace);
  const fingerprint = digest(workspaceText(workspace));
  const committed = await receipt(client);
  if (committed) {
    if (committed.digest !== fingerprint && committed.digest !== digest(sortedStringify(workspace)))
      throw new HttpError(409, "This account already has a different cloud workspace.");
    return { ...committed, reconciled: true };
  }
  for (const table of [
    ...Object.values(workspaceTables),
    ...Object.values(supportTables),
    "settings",
  ]) {
    const found = await client.query(`SELECT 1 FROM panam.${table} LIMIT 1`);
    if (found.rowCount)
      throw new HttpError(409, "This account already has cloud workspace records.");
  }

  const accountArtwork: Row[] = [];
  const upiLogos: Row[] = [];
  const imageIds = new Map<string, string>();
  async function saveImage(value: string) {
    const image = parseArtwork(value);
    const fingerprintAndType = image.hash + image.mime;
    const previous = imageIds.get(fingerprintAndType);
    if (previous) return previous;
    const id = randomUUID();
    const objectKey = `${owner}/initial/${fingerprint}/${image.hash}.${image.mime.split("/")[1]}`;
    // B5.4b.1 per-owner artwork quota (under caller lockWorkspace; no schema; no ledger effect)
    const { assertStorageQuota } = await import("./storage-quota");
    await assertStorageQuota(client, owner, { artworkBytes: image.bytes.length });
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
    imageIds.set(fingerprintAndType, id);
    return id;
  }

  for (const [key, table] of Object.entries(workspaceTables)) {
    const data = workspace.backup[key as keyof typeof workspaceTables].map(encode);
    if (key === "accounts")
      for (const row of data) {
        delete row.logo_image;
        delete row.card_artwork;
      }
    if (key === "transactions")
      for (const row of data) {
        row.has_additional_payment_methods = row.additional_payment_methods !== undefined;
        delete row.additional_payment_methods;
      }
    await insert(client, table, owner, data);
  }
  await insert(
    client,
    "transaction_payment_methods",
    owner,
    workspace.backup.transactions.flatMap((row) =>
      (row.additionalPaymentMethods ?? []).map((method, ordinal) => ({
        ...encode(method),
        transaction_id: row.id,
        ordinal,
      })),
    ),
  );
  const { upiLogos: logos, ...settings } = workspace.backup.settings;
  await insert(client, "settings", owner, [
    { ...encode(settings), has_upi_logos: logos !== undefined },
  ]);
  for (const account of workspace.backup.accounts) {
    if (account.logoImage)
      accountArtwork.push({
        account_id: account.id,
        role: "logo",
        object_id: await saveImage(account.logoImage),
      });
    if (account.cardArtwork)
      accountArtwork.push({
        account_id: account.id,
        role: "card",
        object_id: await saveImage(account.cardArtwork),
      });
  }
  for (const [app, image] of Object.entries(logos ?? {}))
    upiLogos.push({ app_key: app, object_id: await saveImage(image) });
  await insert(client, "account_artwork", owner, accountArtwork);
  await insert(client, "upi_logos", owner, upiLogos);
  for (const [key, table] of Object.entries(supportTables)) {
    await insert(client, table, owner, workspace[key as keyof typeof supportTables].map(encode));
  }
  await client.query("SET CONSTRAINTS ALL IMMEDIATE");
  const reconstructed = await load(client, storage, fingerprint);
  if (workspaceText(reconstructed) !== workspaceText(workspace))
    throw new Error("Workspace verification failed.");
  const id = randomUUID();
  await client.query(
    `INSERT INTO panam.migration_runs(owner_id,id,payload_sha256,status,manifest)
  VALUES ($1,$2,decode($3,'hex'),'initial_committed',$4)`,
    [owner, id, fingerprint, JSON.stringify(workspaceReport(reconstructed))],
  );
  return { id, digest: fingerprint, reconciled: true };
}

export function workspaceService(db: Pool, storage: Storage) {
  return {
    status: (owner: string) => withOwner(db, owner, (client) => receipt(client)),
    download: (owner: string, review: false | number = false) =>
      withOwner(db, owner, async (client) => {
        await lockWorkspace(client, owner);
        const committed = await receipt(client);
        if (!committed) throw new HttpError(404, "No cloud workspace has been migrated.");
        const checkpoint = await workspaceCheckpoint(client, committed.id);
        const workspace = await load(
          client,
          storage,
          checkpoint.revision === 0 ? committed.digest : undefined,
        );
        return {
          ownerId: owner,
          id: committed.id,
          initialDigest: committed.digest,
          digest: digest(workspaceText(workspace)),
          checkpoint,
          workspace,
          ...(review !== false
            ? {
                tombstones: (
                  await client.query(
                    "SELECT store,id FROM panam.sync_tombstones WHERE owner_id=$1 AND store <> 'jobRuns'",
                    [owner],
                  )
                ).rows,
                changedIds: (
                  await client.query<{ id: string }>(
                    `SELECT DISTINCT entry->>'id' AS id FROM panam.sync_changes,
               LATERAL jsonb_array_elements(changes->'changes') entry
               WHERE owner_id=$1 AND sequence>$2 AND sequence<=$3 AND entry->>'store' <> 'jobRuns'`,
                    [owner, review, checkpoint.revision],
                  )
                ).rows.map(({ id }) => id),
              }
            : {}),
        };
      }),
    publish: (owner: string, workspace: Workspace) =>
      withOwner(db, owner, async (client) => {
        await lockWorkspace(client, owner);
        return publishWorkspace(client, storage, owner, workspace);
      }),
  };
}
