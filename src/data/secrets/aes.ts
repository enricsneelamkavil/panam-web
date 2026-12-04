/**
 * AES-GCM secrets service — D-05, `09` §15.
 *
 * - One non-extractable AES-GCM-256 master key, generated on first use and
 *   stored in `meta.masterKey` as a `CryptoKey` (structured clone keeps it
 *   non-extractable, so the raw key bytes never exist in JS — verified in
 *   `secrets.test.ts` against `fake-indexeddb`).
 * - Every secret is stored as `{ ciphertext, iv }` with a fresh 96-bit IV
 *   per encryption; plaintext exists only inside `set`/`get` and is never
 *   returned by list operations, logged, or placed in an `AppError`.
 * - Crypto calls are deliberately **outside** any Dexie transaction: they are
 *   not IndexedDB requests, and awaiting one inside an open transaction can
 *   let it auto-commit (`09` §6.4, `unit-of-work.ts`).
 */

import type { Instant, UUID } from "@/domain/models/entities";
import type { SecretKind, SecretRecord } from "@/domain/models/supporting";
import { newId } from "@/lib/ids";
import { err, ok, type AppError, type Result } from "@/lib/result";

import type { RepoContext } from "../repositories/run";
import { write } from "../repositories/run";
import { ALL_STORES } from "../db/schema";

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

/** Reads a non-extractable key or prepares one for atomic initialization with the secret. */
async function readMasterKey(
  ctx: RepoContext,
): Promise<Result<{ key: CryptoKey; created: boolean }>> {
  if (typeof crypto === "undefined" || !crypto.subtle) return err(cryptoUnavailable());
  const stored = (await ctx.db.meta.get(MASTER_KEY_META))?.value;
  if (stored instanceof CryptoKey) return ok({ key: stored, created: false });
  try {
    const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
      "encrypt",
      "decrypt",
    ]);
    return ok({ key, created: true });
  } catch {
    return err(cryptoUnavailable());
  }
}

async function loadMasterKey(ctx: RepoContext): Promise<Result<CryptoKey>> {
  if (typeof crypto === "undefined" || !crypto.subtle) return err(cryptoUnavailable());
  const stored = (await ctx.db.meta.get(MASTER_KEY_META))?.value;
  if (stored instanceof CryptoKey) return ok(stored);
  return err(cryptoUnavailable());
}

/** Writes the encrypted secret and, on first use, master key without idle-transaction gaps. */
async function writeSecret(
  ctx: RepoContext,
  record: SecretRecord,
  createdKey: CryptoKey | null,
): Promise<void> {
  await ctx.db.transaction("rw", [...ALL_STORES], async () => {
    if (createdKey) await ctx.db.meta.put({ key: MASTER_KEY_META, value: createdKey });
    await ctx.db.secrets.put(record);
  });
}

export type SecretsService = {
  /** Encrypts `plaintext` and stores it. Returns the record (no plaintext). */
  set(input: {
    kind: SecretKind;
    refId?: string;
    plaintext: string;
    createdAt?: Instant;
  }): Promise<Result<{ id: UUID }>>;
  /** Decrypts one secret. The plaintext never leaves this function's caller. */
  get(id: UUID): Promise<Result<string>>;
  listByKind(kind: SecretKind): Promise<SecretRecord[]>;
  remove(id: UUID): Promise<boolean>;
};

export function secretsService(ctx: RepoContext): SecretsService {
  const { db } = ctx;

  return {
    async set({ kind, refId, plaintext, createdAt }) {
      let ciphertext: ArrayBuffer;
      let iv: Uint8Array<ArrayBuffer>;
      let createdKey: CryptoKey | null = null;
      // WebCrypto work must finish before opening an IndexedDB transaction.
      const master = await readMasterKey(ctx);
      if (!master.ok) return master;
      try {
        iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
        ciphertext = await crypto.subtle.encrypt(
          { name: "AES-GCM", iv },
          master.value.key,
          encoder.encode(plaintext),
        );
        if (master.value.created) createdKey = master.value.key;
      } catch {
        return err(cryptoUnavailable());
      }

      const record: SecretRecord = {
        id: newId(),
        kind,
        ...(refId === undefined ? {} : { refId }),
        ciphertext,
        iv,
        createdAt: createdAt ?? ctx.now(),
      };
      await writeSecret(ctx, record, createdKey);
      return ok({ id: record.id });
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
      const key = await loadMasterKey(ctx);
      if (!key.ok) return key;
      try {
        const plain = await crypto.subtle.decrypt(
          { name: "AES-GCM", iv: record.iv },
          key.value,
          record.ciphertext,
        );
        return ok(decoder.decode(plain));
      } catch {
        return err(unreadable());
      }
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
