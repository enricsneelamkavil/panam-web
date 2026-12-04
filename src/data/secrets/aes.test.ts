/**
 * AES-GCM secrets service — D-05, `09` §15, `10` Phase 2.
 *
 * Verifies the encryption round trip, that plaintext never persists in any
 * readable form, that the master key survives as a non-extractable
 * structured clone, and that tampering is detected.
 */

import { describe, expect, it } from "vitest";

import type { PanamDatabase } from "@/data/db/schema";
import { withTestDatabase } from "@/data/testing/harness";

import { createRepoContext, type RepoContext } from "@/data/repositories/run";
import { secretsService } from "./aes";

const NOW = 1_772_000_000_000;

function ctxFor(db: PanamDatabase): RepoContext {
  return createRepoContext(db, { now: () => NOW, deviceId: "test-device" });
}

describe("secretsService", () => {
  it("encrypts, stores and decrypts a secret", async () => {
    await withTestDatabase(async (db) => {
      const secrets = secretsService(ctxFor(db));

      const stored = await secrets.set({ kind: "aiApiKey", plaintext: "sk-live-abc123" });
      expect(stored.ok).toBe(true);
      if (!stored.ok) return;

      const record = await db.secrets.get(stored.value.id);
      expect(record).toBeDefined();
      // The record itself never contains the plaintext.
      expect(JSON.stringify(record)).not.toContain("sk-live-abc123");
      expect(record?.kind).toBe("aiApiKey");
      expect(record?.createdAt).toBe(NOW);

      const read = await secrets.get(stored.value.id);
      expect(read).toEqual({ ok: true, value: "sk-live-abc123" });
    });
  });

  it("encrypts and retrieves the first passphrase atomically with master-key initialization", async () => {
    await withTestDatabase(async (db) => {
      const secrets = secretsService(ctxFor(db));
      const saved = await secrets.set({
        kind: "appLock",
        refId: "app-lock",
        plaintext: "sample-unlock",
      });
      expect(saved.ok).toBe(true);
      expect((await db.meta.get("masterKey"))?.value).toBeInstanceOf(CryptoKey);
      if (!saved.ok) return;
      expect(await secrets.get(saved.value.id)).toEqual({ ok: true, value: "sample-unlock" });
    });
  });

  it("persists one non-extractable master key across sessions", async () => {
    await withTestDatabase(async (db) => {
      const secrets = secretsService(ctxFor(db));
      const first = await secrets.set({ kind: "aiApiKey", plaintext: "one" });
      expect(first.ok).toBe(true);
      if (!first.ok) return;

      const row = await db.meta.get("masterKey");
      expect(row?.value).toBeInstanceOf(CryptoKey);
      const key = row?.value as CryptoKey;
      expect(key.extractable).toBe(false);
      expect(key.algorithm).toMatchObject({ name: "AES-GCM", length: 256 });

      // A second write reuses the same persisted key (round trip proves it).
      const second = await secrets.set({ kind: "oauth", plaintext: "two" });
      expect(second.ok).toBe(true);
      if (!second.ok) return;
      expect((await secrets.get(first.value.id)).ok).toBe(true);
      expect((await secrets.get(second.value.id)).ok).toBe(true);
    });
  });

  it("uses a fresh IV per encryption", async () => {
    await withTestDatabase(async (db) => {
      const secrets = secretsService(ctxFor(db));
      const a = await secrets.set({ kind: "aiApiKey", plaintext: "same" });
      const b = await secrets.set({ kind: "aiApiKey", plaintext: "same" });
      if (!a.ok || !b.ok) throw new Error("set failed");

      const rowA = await db.secrets.get(a.value.id);
      const rowB = await db.secrets.get(b.value.id);
      if (!rowA || !rowB) throw new Error("records missing");
      const bytes = (value: ArrayBuffer | Uint8Array): string => {
        const view = value instanceof Uint8Array ? value : new Uint8Array(value);
        return [...view].join(",");
      };
      expect(bytes(rowA.iv)).not.toBe(bytes(rowB.iv));
      expect(bytes(rowA.ciphertext)).not.toBe(bytes(rowB.ciphertext));
    });
  });

  it("detects tampered ciphertext", async () => {
    await withTestDatabase(async (db) => {
      const secrets = secretsService(ctxFor(db));
      const stored = await secrets.set({ kind: "aiApiKey", plaintext: "original" });
      if (!stored.ok) throw new Error("set failed");

      // Flip one byte of the stored ciphertext (GCM authentication tag fails).
      const record = await db.secrets.get(stored.value.id);
      if (!record) throw new Error("record missing");
      const tampered = new Uint8Array(record.ciphertext).slice();
      tampered[0] = (tampered[0] ?? 0) ^ 0xff;
      await db.secrets.put({ ...record, ciphertext: tampered.buffer as ArrayBuffer });

      const read = await secrets.get(stored.value.id);
      expect(read.ok).toBe(false);
      if (read.ok) return;
      expect(read.error.code).toBe("secret.unreadable");
      // The error never echoes any plaintext or key material.
      expect(read.error.message).not.toContain("original");
    });
  });

  it("lists by kind without exposing plaintext and removes rows", async () => {
    await withTestDatabase(async (db) => {
      const secrets = secretsService(ctxFor(db));
      const a = await secrets.set({ kind: "aiApiKey", plaintext: "alpha" });
      const b = await secrets.set({ kind: "oauth", plaintext: "beta" });
      if (!a.ok || !b.ok) throw new Error("set failed");

      const apiKeys = await secrets.listByKind("aiApiKey");
      expect(apiKeys).toHaveLength(1);
      expect(JSON.stringify(apiKeys)).not.toContain("alpha");

      expect(await secrets.remove(a.value.id)).toBe(true);
      expect(await secrets.remove(a.value.id)).toBe(false);
      expect(await secrets.listByKind("aiApiKey")).toHaveLength(0);

      const missing = await secrets.get(a.value.id);
      expect(missing.ok).toBe(false);
      if (missing.ok) return;
      expect(missing.error.code).toBe("secret.not-found");

      // The other secret is untouched.
      expect(await secrets.get(b.value.id)).toEqual({ ok: true, value: "beta" });
    });
  });
});
