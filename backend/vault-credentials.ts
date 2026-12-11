import { createCipheriv, createDecipheriv, randomBytes, timingSafeEqual } from "node:crypto";
import type { PoolClient } from "pg";

type Keyring = Readonly<Record<string, string>>;
type Envelope = { key_id: string; nonce: Buffer; tag: Buffer; ciphertext: Buffer };
type Failure = "unknownKey" | "malformed" | "authenticationFailed" | "unsupportedPurpose";

class VaultCredentialError extends Error {
  readonly reason: Failure;

  constructor(reason: Failure) {
    super("The encrypted credential could not be authenticated.");
    this.reason = reason;
  }
}

function keyBytes(keys: Keyring, id: string) {
  if (!Object.hasOwn(keys, id)) throw new VaultCredentialError("unknownKey");
  const key = Buffer.from(keys[id]!, "base64url");
  if (key.length !== 32) {
    key.fill(0);
    throw new VaultCredentialError("unknownKey");
  }
  return key;
}

export function googleRefreshAad(
  ownerId: string,
  integrationId: string,
  id: string,
  keyId: string,
) {
  return Buffer.from(JSON.stringify([ownerId, integrationId, id, "google_refresh", keyId]));
}

export function statementPasswordAad(
  ownerId: string,
  scope: { accountId: string | null; ruleId: string | null; institutionKey: string | null },
) {
  return Buffer.from(JSON.stringify([ownerId, scope]));
}

export function sealVaultCredential(
  value: string | Buffer,
  keyId: string,
  keys: Keyring,
  aad: Buffer,
) {
  const nonce = randomBytes(12);
  const key = keyBytes(keys, keyId);
  try {
    const cipher = createCipheriv("aes-256-gcm", key, nonce, { authTagLength: 16 });
    cipher.setAAD(aad);
    const encrypted =
      typeof value === "string" ? cipher.update(value, "utf8") : cipher.update(value);
    const ciphertext = Buffer.concat([encrypted, cipher.final()]);
    return { nonce, tag: cipher.getAuthTag(), ciphertext, keyId };
  } finally {
    key.fill(0);
  }
}

export function openVaultCredential(row: Envelope, keys: Keyring, aad: Buffer) {
  const key = keyBytes(keys, row.key_id);
  let bytes: Buffer | undefined;
  try {
    if (row.nonce.length !== 12 || row.tag.length !== 16 || row.ciphertext.length === 0)
      throw new VaultCredentialError("malformed");
    const decipher = createDecipheriv("aes-256-gcm", key, row.nonce, { authTagLength: 16 });
    decipher.setAAD(aad);
    decipher.setAuthTag(row.tag);
    bytes = decipher.update(row.ciphertext);
    return Buffer.concat([bytes, decipher.final()]);
  } catch (error) {
    if (error instanceof VaultCredentialError) throw error;
    throw new VaultCredentialError("authenticationFailed");
  } finally {
    key.fill(0);
    bytes?.fill(0);
  }
}

const tables = ["vault_secrets", "statement_passwords"] as const;
type Table = (typeof tables)[number];
type Mode = "inventory" | "apply";
type Row = Envelope & { owner_id: string; id: string };
type SecretRow = Row & { purpose: string; integration_id: string | null };
type PasswordRow = Row & {
  account_id: string | null;
  rule_id: string | null;
  institution_key: string | null;
};
type Counts = Record<Failure | "active" | "needsRotation" | "rotated", number>;
type Cursor = { table: Table; owner: string; id: string };

export const VAULT_ROTATION_MAX_BATCH = 100;

function decodeCursor(cursor: string | undefined, activeKeyId: string, mode: Mode): Cursor | null {
  if (!cursor) return null;
  const [version, table, owner, id, active, cursorMode, ...extra] = cursor.split(":");
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  if (
    version !== "1" ||
    (table !== "vault_secrets" && table !== "statement_passwords") ||
    !owner ||
    !id ||
    !uuid.test(owner) ||
    !uuid.test(id) ||
    active !== Buffer.from(activeKeyId).toString("base64url") ||
    cursorMode !== mode ||
    extra.length
  )
    throw new Error("Invalid rotation cursor for this key and mode.");
  return { table, owner, id };
}

/** One explicit operator batch on a dedicated client with no open transaction. */
export async function rotateVaultBatch(
  client: Pick<PoolClient, "query">,
  options: { keys: Keyring; activeKeyId: string; limit: number; mode: Mode; cursor?: string },
) {
  const { keys, activeKeyId, limit, mode } = options;
  if (!Number.isInteger(limit) || limit < 1 || limit > VAULT_ROTATION_MAX_BATCH)
    throw new Error("Invalid vault rotation batch size.");
  const activeKey = keyBytes(keys, activeKeyId);
  try {
    for (const [id, encoded] of Object.entries(keys)) {
      if (id === activeKeyId) continue;
      const other = Buffer.from(encoded, "base64url");
      const same = other.length === activeKey.length && timingSafeEqual(other, activeKey);
      other.fill(0);
      if (same) throw new Error("The active key must use distinct key material.");
    }
  } finally {
    activeKey.fill(0);
  }
  const cursor = decodeCursor(options.cursor, activeKeyId, mode);
  const apply = mode === "apply";
  const groups = new Map<string, { credentialType: string; keyId: string; counts: Counts }>();
  let processed = 0;
  let last: Cursor | undefined;
  let retirementBlockers = 0;

  await client.query(apply ? "BEGIN" : "BEGIN READ ONLY");
  try {
    // A role subject to filtering must fail, rather than report an empty vault.
    await client.query("SET LOCAL row_security = off");
    await client.query("SET LOCAL lock_timeout = '2s'");
    await client.query("SET LOCAL statement_timeout = '10s'");
    for (const table of tables.slice(cursor ? tables.indexOf(cursor.table) : 0)) {
      const after = cursor?.table === table ? cursor : null;
      const fields =
        table === "vault_secrets" ? "purpose,integration_id" : "account_id,rule_id,institution_key";
      const page = await client.query<SecretRow | PasswordRow>(
        `SELECT owner_id,id,key_id,nonce,tag,ciphertext,${fields} FROM panam.${table}
         ${after ? "WHERE (owner_id,id) > ($2::uuid,$3::uuid)" : ""}
         ORDER BY owner_id,id LIMIT $1 ${apply ? "FOR UPDATE" : ""}`,
        after ? [limit - processed, after.owner, after.id] : [limit - processed],
      );
      for (const row of page.rows) {
        const type =
          "purpose" in row
            ? row.purpose === "google_refresh"
              ? "google_refresh"
              : "unsupported_vault_purpose"
            : "pdf_password";
        const groupId = JSON.stringify([type, row.key_id]);
        const group = groups.get(groupId) ?? {
          credentialType: type,
          keyId: row.key_id,
          counts: {
            active: 0,
            needsRotation: 0,
            rotated: 0,
            unknownKey: 0,
            malformed: 0,
            authenticationFailed: 0,
            unsupportedPurpose: 0,
          },
        };
        groups.set(groupId, group);
        let state: keyof Counts;
        try {
          let aad: (keyId: string) => Buffer;
          if ("purpose" in row) {
            const { owner_id, integration_id, id } = row;
            if (row.purpose !== "google_refresh" || !integration_id)
              throw new VaultCredentialError("unsupportedPurpose");
            aad = (idOfKey) => googleRefreshAad(owner_id, integration_id, id, idOfKey);
          } else {
            aad = () =>
              statementPasswordAad(row.owner_id, {
                accountId: row.account_id,
                ruleId: row.rule_id,
                institutionKey: row.institution_key,
              });
          }
          const plaintext = openVaultCredential(row, keys, aad(row.key_id));
          try {
            state = row.key_id === activeKeyId ? "active" : "needsRotation";
            if (apply && state === "needsRotation") {
              const { keyId, nonce, tag, ciphertext } = sealVaultCredential(
                plaintext,
                activeKeyId,
                keys,
                aad(activeKeyId),
              );
              const updated = await client.query(
                `UPDATE panam.${table} SET key_id=$3,nonce=$4,tag=$5,ciphertext=$6 WHERE owner_id=$1 AND id=$2`,
                [row.owner_id, row.id, keyId, nonce, tag, ciphertext],
              );
              if (updated.rowCount !== 1) throw new Error("The locked credential changed.");
              state = "rotated";
            }
          } finally {
            plaintext.fill(0);
          }
        } catch (error) {
          if (!(error instanceof VaultCredentialError)) throw error;
          state = error.reason;
        }
        group.counts[state]++;
        if (state !== "active" && state !== "rotated") retirementBlockers++;
        last = { table, owner: row.owner_id, id: row.id };
        processed++;
      }
      if (processed === limit) break;
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  }
  return {
    mode,
    activeKeyId,
    processed,
    retirementBlockers,
    counts: [...groups.values()],
    nextCursor:
      processed === limit && last
        ? `1:${last.table}:${last.owner}:${last.id}:${Buffer.from(activeKeyId).toString("base64url")}:${mode}`
        : null,
  };
}
