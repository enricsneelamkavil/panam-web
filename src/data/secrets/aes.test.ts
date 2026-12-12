/**
 * AES-GCM secrets service — D-05, `09` §15, `10` Phase 2.
 *
 * Verifies the encryption round trip, that plaintext never persists in any
 * readable form, that the master key survives as a non-extractable
 * structured clone, and that tampering is detected.
 */

import { describe, expect, it, vi } from "vitest";

import { PanamDatabase } from "@/data/db/schema";
import { withTestDatabase } from "@/data/testing/harness";
import { seedLegacyAppLockPassphrase } from "@/data/testing/app-lock";
import { connectGoogleIdentity, getGoogleIdentity } from "@/integrations/google-identity";

import { createRepoContext, type RepoContext } from "@/data/repositories/run";
import { decryptSecret, readMasterKey, secretsService } from "./aes";

const NOW = 1_772_000_000_000;

function ctxFor(db: PanamDatabase): RepoContext {
  return createRepoContext(db, { now: () => NOW, deviceId: "test-device" });
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("secretsService", () => {
  it("keeps concurrent first-time display identity and passphrase saves readable across connections", async () => {
    await withTestDatabase(async (db) => {
      const second = new PanamDatabase(db.name);
      try {
        await second.open();
        const identityCtx = ctxFor(db);
        const lockCtx = ctxFor(second);
        const identityEncrypting = deferred();
        const resumeIdentity = deferred();
        const encrypt = crypto.subtle.encrypt.bind(crypto.subtle);
        vi.spyOn(crypto.subtle, "encrypt").mockImplementationOnce(async (...args) => {
          identityEncrypting.resolve();
          await resumeIdentity.promise;
          return encrypt(...args);
        });
        const claims = { sub: "synthetic", name: "Test owner", email: "owner@example.test" };
        const payload = btoa(JSON.stringify(claims));
        const identityWrite = connectGoogleIdentity(identityCtx, `fixture.${payload}.fixture`);
        await identityEncrypting.promise;
        try {
          expect((await second.meta.get("masterKey"))?.value).toBeInstanceOf(CryptoKey);
          await seedLegacyAppLockPassphrase(lockCtx, "synthetic-passphrase");
        } finally {
          resumeIdentity.resolve();
          await identityWrite;
        }

        expect(await getGoogleIdentity(lockCtx)).toEqual(claims);
        const [passphrase] = await secretsService(identityCtx).listByKind("appLock");
        expect(await secretsService(identityCtx).get(passphrase!.id)).toEqual({
          ok: true,
          value: "synthetic-passphrase",
        });
      } finally {
        second.close();
      }
    });
  });

  it("uses the committed winner when two connections generate first-time key candidates", async () => {
    await withTestDatabase(async (db) => {
      const second = new PanamDatabase(db.name);
      try {
        await second.open();
        const candidateStarted = deferred();
        const resumeCandidate = deferred();
        const generate = crypto.subtle.generateKey.bind(crypto.subtle);
        const generateSpy = vi.spyOn(crypto.subtle, "generateKey");
        generateSpy.mockImplementationOnce(async (...args) => {
          candidateStarted.resolve();
          await resumeCandidate.promise;
          return generate(...args);
        });
        const firstSecrets = secretsService(ctxFor(db));
        const secondSecrets = secretsService(ctxFor(second));
        const firstWrite = firstSecrets.set({ kind: "pdfStatement", plaintext: "synthetic-pdf" });
        await candidateStarted.promise;
        try {
          expect(await db.meta.get("masterKey")).toBeUndefined();
          const secondWrite = await secondSecrets.set({
            kind: "oauth",
            plaintext: "synthetic-oauth",
          });
          if (!secondWrite.ok) throw new Error("Second write failed");
          expect(await firstSecrets.get(secondWrite.value.id)).toEqual({
            ok: true,
            value: "synthetic-oauth",
          });
          resumeCandidate.resolve();
          const first = await firstWrite;
          if (!first.ok) throw new Error("First write failed");
          expect(await secondSecrets.get(first.value.id)).toEqual({
            ok: true,
            value: "synthetic-pdf",
          });
          expect((await firstSecrets.get(secondWrite.value.id)).ok).toBe(true);
          expect(generateSpy).toHaveBeenCalledTimes(2);
        } finally {
          resumeCandidate.resolve();
          await firstWrite;
        }
      } finally {
        second.close();
      }
    });
  });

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

  it("commits the first master key before saving the passphrase", async () => {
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
      db.close();
      await db.open();
      const generate = vi.spyOn(crypto.subtle, "generateKey");
      const second = await secrets.set({ kind: "oauth", plaintext: "two" });
      expect(second.ok).toBe(true);
      if (!second.ok) return;
      expect(generate).not.toHaveBeenCalled();
      expect((await secrets.get(first.value.id)).ok).toBe(true);
      expect((await secrets.get(second.value.id)).ok).toBe(true);
    });
  });

  it("reports failed initialization, leaves no ciphertext, and can retry", async () => {
    await withTestDatabase(async (db) => {
      const secrets = secretsService(ctxFor(db));
      const input = { kind: "pdfStatement", plaintext: "synthetic-pdf" } as const;
      vi.spyOn(crypto.subtle, "generateKey").mockRejectedValueOnce(new Error("test failure"));
      expect(await secrets.set(input)).toMatchObject({
        ok: false,
        error: { code: "secret.crypto-unavailable" },
      });
      vi.spyOn(db.meta, "add").mockRejectedValueOnce(new Error("test failure"));
      expect(await secrets.set(input)).toMatchObject({
        ok: false,
        error: { code: "secret.write-failed" },
      });
      expect(await db.meta.get("masterKey")).toBeUndefined();
      expect(await db.secrets.count()).toBe(0);

      const retry = await secrets.set(input);
      if (!retry.ok) throw new Error("Retry failed");
      expect(await secrets.get(retry.value.id)).toEqual({ ok: true, value: input.plaintext });
    });
  });

  it("reuses a committed key after a failed secret write", async () => {
    await withTestDatabase(async (db) => {
      const secrets = secretsService(ctxFor(db));
      const input = { kind: "pdfStatement", plaintext: "synthetic-pdf" } as const;
      vi.spyOn(db.secrets, "add").mockRejectedValueOnce(new Error("test failure"));
      expect(await secrets.set(input)).toMatchObject({
        ok: false,
        error: { code: "secret.write-failed" },
      });
      expect(await db.secrets.count()).toBe(0);
      expect((await db.meta.get("masterKey"))?.value).toBeInstanceOf(CryptoKey);

      const generate = vi.spyOn(crypto.subtle, "generateKey");
      const retry = await secrets.set(input);
      if (!retry.ok) throw new Error("Retry failed");
      expect(await secrets.get(retry.value.id)).toEqual({ ok: true, value: input.plaintext });
      expect(generate).not.toHaveBeenCalled();
    });
  });

  it("rejects a save if the connection reopens while encryption is pending", async () => {
    await withTestDatabase(async (db) => {
      const secrets = secretsService(ctxFor(db));
      const input = { kind: "pdfStatement", plaintext: "synthetic-pdf" } as const;
      const encrypt = crypto.subtle.encrypt.bind(crypto.subtle);
      vi.spyOn(crypto.subtle, "encrypt").mockImplementationOnce(async (...args) => {
        db.close();
        await db.open();
        return encrypt(...args);
      });
      expect(await secrets.set(input)).toMatchObject({
        ok: false,
        error: { code: "secret.write-failed" },
      });
      expect(await db.secrets.count()).toBe(0);
      const retry = await secrets.set(input);
      if (!retry.ok) throw new Error("Retry failed");
      expect(await secrets.get(retry.value.id)).toEqual({ ok: true, value: input.plaintext });
    });
  });

  it.each(["missing", "invalid", "encrypt-only"])(
    "preserves existing ciphertext when the database key is %s",
    async (state) => {
      await withTestDatabase(async (db) => {
        const secrets = secretsService(ctxFor(db));
        const saved = await secrets.set({ kind: "appLock", plaintext: "synthetic-passphrase" });
        if (!saved.ok) throw new Error("Setup failed");
        const record = await db.secrets.get(saved.value.id);
        if (state === "missing") {
          await db.meta.delete("masterKey");
        } else {
          const value =
            state === "invalid"
              ? null
              : await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
                  "encrypt",
                ]);
          await db.meta.put({ key: "masterKey", value });
        }

        const generate = vi.spyOn(crypto.subtle, "generateKey");
        const failure = { ok: false, error: { code: "secret.unreadable" } };
        expect(await secrets.get(saved.value.id)).toMatchObject(failure);
        expect(await secrets.set({ kind: "oauth", plaintext: "synthetic-oauth" })).toMatchObject(
          failure,
        );
        expect(generate).not.toHaveBeenCalled();
        expect(await db.secrets.toArray()).toEqual([record]);
        const key = await db.meta.get("masterKey");
        if (state === "missing") expect(key).toBeUndefined();
        else if (state === "invalid") expect(key?.value).toBeNull();
        else expect(key?.value).toMatchObject({ usages: ["encrypt"] });
      });
    },
  );

  it("keeps key initialization and passphrase authentication isolated between owner databases", async () => {
    await withTestDatabase(async (first) => {
      await withTestDatabase(async (second) => {
        const ownerA = ctxFor(first);
        const ownerB = ctxFor(second);
        const generate = vi.spyOn(crypto.subtle, "generateKey");
        await Promise.all([
          seedLegacyAppLockPassphrase(ownerA, "synthetic-first-owner"),
          seedLegacyAppLockPassphrase(ownerB, "synthetic-second-owner"),
        ]);
        expect(generate).toHaveBeenCalledTimes(2);
        const a = secretsService(ownerA);
        const b = secretsService(ownerB);
        const [recordA] = await a.listByKind("appLock");
        const [recordB] = await b.listByKind("appLock");
        expect(await a.get(recordA!.id)).toEqual({ ok: true, value: "synthetic-first-owner" });
        expect(await b.get(recordB!.id)).toEqual({ ok: true, value: "synthetic-second-owner" });
        const secondKey = await readMasterKey(second);
        if (!secondKey.ok || !secondKey.value) throw new Error("Second key missing");
        expect(await decryptSecret(secondKey.value, recordA!)).toMatchObject({
          ok: false,
          error: { code: "secret.unreadable" },
        });
      });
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

      const next = await secrets.set({ kind: "oauth", plaintext: "synthetic-oauth" });
      if (!next.ok) throw new Error("Write with existing key failed");
      expect(await secrets.get(next.value.id)).toEqual({ ok: true, value: "synthetic-oauth" });
      expect(await db.secrets.get(record.id)).toEqual({ ...record, ciphertext: tampered.buffer });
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
