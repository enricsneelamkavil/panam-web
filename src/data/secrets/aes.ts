/**
 * AES-GCM secrets service — D-05, `09` §15.
 *
 * - One non-extractable AES-GCM-256 master key, generated on first use and
 *   stored in `meta.masterKey` as a `CryptoKey` (structured clone keeps it
 *   non-extractable). IndexedDB serializes key selection across connections.
 * - Every secret is stored as `{ ciphertext, iv }` with a fresh 96-bit IV
 *   per encryption; plaintext exists only inside `set`/`get` and is never
 *   returned by list operations, logged, or placed in an `AppError`.
 * - Crypto calls are deliberately **outside** any Dexie transaction: they are
 *   not IndexedDB requests, and awaiting one inside an open transaction can
 *   let it auto-commit (`09` §6.4, `unit-of-work.ts`).
 */

import Dexie from "dexie";

import type { Instant, UUID } from "@/domain/models/entities";
import type { SecretKind, SecretRecord } from "@/domain/models/supporting";
import { newId } from "@/lib/ids";
import { err, ok, type AppError, type Result } from "@/lib/result";

import type { RepoContext } from "../repositories/run";
import { write } from "../repositories/run";
import type { PanamDatabase } from "../db/schema";

const MASTER_KEY_META = "masterKey";
const IV_BYTES = 12;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function cryptoUnavailable(): AppError {
  return {
    kind: "storage",
    code: "secret.crypto-unavailable",
    message: "Encryption is unavailable in this browser session.",
  };
}

function unreadable(): AppError {
  return {
    kind: "storage",
    code: "secret.unreadable",
    message: "A stored secret could not be decrypted.",
  };
}

function storageUnavailable(): AppError {
  return { kind: "storage", code: "secret.write-failed", message: "Could not save the secret." };
}

export function secretCryptoAvailable() {
  return typeof crypto !== "undefined" && !!crypto.subtle && typeof CryptoKey !== "undefined";
}

/** Reads the stored key without initializing or changing it. */
export async function readMasterKey(db: PanamDatabase): Promise<Result<CryptoKey | null>> {
  const row = await db.meta.get(MASTER_KEY_META);
  if (!row) return ok(null);
  const key = row.value;
  if (
    typeof CryptoKey === "undefined" ||
    !(key instanceof CryptoKey) ||
    key.type !== "secret" ||
    key.extractable ||
    key.algorithm.name !== "AES-GCM" ||
    !("length" in key.algorithm) ||
    key.algorithm.length !== 256 ||
    !key.usages.includes("encrypt") ||
    !key.usages.includes("decrypt")
  ) {
    return err(unreadable());
  }
  return ok(key);
}

export async function encryptSecret(key: CryptoKey, plaintext: string) {
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    encoder.encode(plaintext),
  );
  return { iv, ciphertext };
}

export async function decryptSecret(
  key: CryptoKey,
  { iv, ciphertext }: Pick<SecretRecord, "iv" | "ciphertext">,
): Promise<Result<string>> {
  try {
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ciphertext);
    return ok(decoder.decode(plain));
  } catch (error) {
    const name = error && typeof error === "object" && "name" in error ? error.name : null;
    return err(
      name === "OperationError" || name === "DataError" || name === "TypeError"
        ? unreadable()
        : cryptoUnavailable(),
    );
  }
}

async function readOrAllowInitialization(db: PanamDatabase): Promise<Result<CryptoKey | null>> {
  const stored = await readMasterKey(db);
  if (!stored.ok || stored.value) return stored;
  // Missing key plus ciphertext indicates loss, not a fresh database.
  return (await db.secrets.count()) === 0 ? stored : err(unreadable());
}

async function committedMasterKey(db: PanamDatabase): Promise<Result<CryptoKey>> {
  const existing = await db.transaction("r", [db.meta, db.secrets], () =>
    readOrAllowInitialization(db),
  );
  if (!existing.ok) return existing;
  if (existing.value) return ok(existing.value);

  let candidate: CryptoKey;
  try {
    candidate = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
      "encrypt",
      "decrypt",
    ]);
  } catch {
    return err(cryptoUnavailable());
  }

  // Recheck under the same write lock on every connection. Use the winner only after commit.
  return db.transaction("rw", [db.meta, db.secrets], async () => {
    const stored = await readOrAllowInitialization(db);
    if (!stored.ok) return stored;
    if (stored.value) return ok(stored.value);
    await db.meta.add({ key: MASTER_KEY_META, value: candidate });
    return ok(candidate);
  });
}

export type SecretsService = {
  /** Encrypts outside the transaction. An optional local metadata write commits with the record. */
  set(
    input: {
      kind: SecretKind;
      refId?: string;
      plaintext: string;
      createdAt?: Instant;
    },
    beforeCommit?: (id: UUID) => Promise<void>,
  ): Promise<Result<{ id: UUID }>>;
  /** Decrypts one secret. The plaintext never leaves this function's caller. */
  get(id: UUID): Promise<Result<string>>;
  listByKind(kind: SecretKind): Promise<SecretRecord[]>;
  remove(id: UUID): Promise<boolean>;
};

export function secretsService(ctx: RepoContext): SecretsService {
  const { db } = ctx;

  return {
    async set({ kind, refId, plaintext, createdAt }, beforeCommit) {
      if (typeof crypto === "undefined" || !crypto.subtle) return err(cryptoUnavailable());
      if (Dexie.currentTransaction) return err(storageUnavailable());

      const master = await committedMasterKey(db).catch(() => err(storageUnavailable()));
      if (!master.ok) return master;
      const connection = db.backendDB();
      if (!connection) return err(storageUnavailable());

      let encrypted: Awaited<ReturnType<typeof encryptSecret>>;
      try {
        encrypted = await encryptSecret(master.value, plaintext);
      } catch {
        return err(cryptoUnavailable());
      }

      const record: SecretRecord = {
        id: newId(),
        kind,
        ...(refId === undefined ? {} : { refId }),
        ...encrypted,
        createdAt: createdAt ?? ctx.now(),
      };
      return db
        .transaction("rw", beforeCommit ? [db.secrets, db.meta] : [db.secrets], async () => {
          // A reset or connection reopen during encryption can change the database underneath us.
          if (db.backendDB() !== connection) return err(storageUnavailable());
          if (beforeCommit) await beforeCommit(record.id);
          await db.secrets.add(record);
          return ok({ id: record.id });
        })
        .catch(() => err(storageUnavailable()));
    },

    async get(id) {
      const record = await db.secrets.get(id);
      if (!record) {
        return err({
          kind: "not-found",
          code: "secret.not-found",
          message: "That secret is no longer stored.",
        });
      }
      if (!secretCryptoAvailable()) return err(cryptoUnavailable());
      const key = await readMasterKey(db);
      if (!key.ok) return key;
      if (!key.value) return err(unreadable());
      return decryptSecret(key.value, record);
    },

    async listByKind(kind) {
      // `kind` is indexed, but the rows are returned without any plaintext.
      return db.secrets.where("kind").equals(kind).toArray();
    },

    async remove(id) {
      return write(ctx, async () => {
        const record = await db.secrets.get(id);
        if (!record) return false;
        await db.secrets.delete(id);
        return true;
      });
    },
  };
}
