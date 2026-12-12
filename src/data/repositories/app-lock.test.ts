import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { seedLegacyAppLockPassphrase } from "@/data/testing/app-lock";
import * as deviceAuthentication from "@/integrations/device-authentication";
import type { AppLockRecoveryAttempt } from "@/lib/app-lock-recovery";
import { appLockDeviceKey, appLockEnrollmentKey } from "../db/app-lock-enrollment";
import { deleteDatabase, openDatabase } from "../db/open";
import { PanamDatabase } from "../db/schema";
import { secretsService } from "../secrets/aes";
import {
  assertAppLockAccess,
  enrollLocalAppLock,
  manageAppLockDevice,
  readAppLockReadiness,
  readAppLockRecoverySnapshot,
  recoverLocalAppLock,
  setLocalAppLockEnabled,
  verifyAppLockDevice,
  verifyLocalAppLock,
} from "./app-lock";
import { backupRepository } from "./backup";
import { captureWorkspace } from "./cloud-workspace";
import { legacyWorkspaceOwner } from "./local-workspace";
import { createRepoContext, type RepoContext } from "./run";
import {
  checkpointKey,
  conflictKey,
  initialDigestKey,
  parkedPrefix,
  queuePrefix,
} from "./sync-outbox";
import { unitOfWorkFor } from "./unit-of-work";

const passphrase = "synthetic-app-lock";
const scope = { databaseName: "panam", ownerId: null };
const ownerId = "b2eb2153-7cc1-4cf5-8722-d1026bafca3a";
const cloud = { databaseName: `panam-cloud-${ownerId}`, ownerId };
const check = () => {};

let ctx: RepoContext;
beforeEach(async () => {
  const opened = await openDatabase({ name: scope.databaseName });
  if (!opened.ok) throw new Error(opened.error.message);
  ctx = createRepoContext(opened.value.db);
});

afterEach(async () => {
  ctx.db.close();
  await Promise.all([deleteDatabase("panam"), deleteDatabase("panam-b1-device")]);
});

describe("device-local app lock readiness", () => {
  it("uses fresh database evidence independently of the default-enabled preference", async () => {
    expect((await ctx.db.settings.get("app"))?.biometricLockEnabled).toBe(true);
    await expect(readAppLockReadiness(ctx, scope)).resolves.toEqual({
      status: "unconfigured",
      disabled: null,
    });
    await ctx.db.meta.delete(appLockEnrollmentKey);
    await expect(readAppLockReadiness(ctx, scope)).resolves.toEqual({
      status: "ambiguous",
      cause: "unmarked",
    });
    await ctx.db.settings.update("app", { biometricLockEnabled: false });
    await expect(readAppLockReadiness(ctx, scope)).resolves.toMatchObject({ status: "ambiguous" });
  });

  it.each([null, ownerId])(
    "adopts a readable legacy credential without replacing it (owner: %s)",
    async (legacyOwner) => {
      await ctx.db.settings.update("app", { biometricLockEnabled: false });
      await seedLegacyAppLockPassphrase(ctx, passphrase);
      const records = await ctx.db.secrets.toArray();
      const key = await ctx.db.meta.get("masterKey");
      const bound = { ...scope, ownerId: legacyOwner };
      if (legacyOwner) {
        await legacyWorkspaceOwner(legacyOwner);
        await expect(readAppLockReadiness(ctx, scope)).resolves.toMatchObject({
          status: "ambiguous",
        });
      }
      await expect(readAppLockReadiness(ctx, bound)).resolves.toMatchObject({
        status: "configured",
      });
      await expect(verifyLocalAppLock(ctx, bound, "synthetic-wrong", check)).rejects.toThrow(
        "Incorrect passphrase",
      );
      expect(await ctx.db.meta.get(appLockEnrollmentKey)).toBeUndefined();
      const grant = await verifyLocalAppLock(ctx, bound, passphrase, check);
      expect((await ctx.db.meta.get(appLockEnrollmentKey))?.value).toMatchObject({
        status: "enabled",
        ownerId: legacyOwner,
        credentialId: records[0]?.id,
      });
      await expect(assertAppLockAccess(ctx, bound, grant)).resolves.toBeUndefined();
      if (legacyOwner)
        await expect(assertAppLockAccess(ctx, scope, grant)).rejects.toThrow("must be resolved");
      expect((await legacyWorkspaceOwner()) ?? null).toBe(legacyOwner);
      expect(await ctx.db.secrets.toArray()).toEqual(records);
      expect(await ctx.db.meta.get("masterKey")).toEqual(key);
    },
  );

  it("retains explicit disablement across settings updates and reopening", async () => {
    await enrollLocalAppLock(ctx, scope, passphrase, check);
    const grant = await verifyLocalAppLock(ctx, scope, passphrase, check);
    await expect(setLocalAppLockEnabled(ctx, scope, false, null, check)).rejects.toThrow(
      "Incorrect passphrase",
    );
    await expect(
      setLocalAppLockEnabled(ctx, scope, false, "synthetic-wrong", check),
    ).rejects.toThrow("Incorrect passphrase");
    await expect(readAppLockReadiness(ctx, scope)).resolves.toMatchObject({ status: "configured" });
    await setLocalAppLockEnabled(ctx, scope, false, passphrase, check);
    await ctx.db.settings.update("app", { biometricLockEnabled: true });
    ctx.db.close();
    await ctx.db.open();
    await expect(readAppLockReadiness(ctx, scope)).resolves.toMatchObject({
      status: "unconfigured",
      disabled: { credentialId: grant.credentialId },
    });
    expect(await ctx.db.secrets.count()).toBe(1);
    await setLocalAppLockEnabled(ctx, scope, true, null, check);
    await expect(assertAppLockAccess(ctx, scope, grant)).rejects.toThrow("must be resolved");
    await ctx.db.secrets.delete(grant.credentialId);
    await expect(readAppLockReadiness(ctx, scope)).resolves.toEqual({
      status: "damaged",
      cause: "missing-credential",
    });
    await expect(assertAppLockAccess(ctx, scope, null)).rejects.toThrow("must be resolved");
    await expect(enrollLocalAppLock(ctx, scope, passphrase, check)).rejects.toThrow("changed");
  });

  it.each([
    ["missing key", { status: "key-unavailable", cause: "missing" }],
    ["invalid key", { status: "key-unavailable", cause: "invalid" }],
    ["unreadable ciphertext", { status: "damaged", cause: "unreadable-credential" }],
  ])("blocks access and keeps the legacy credential with %s", async (damage, readiness) => {
    await ctx.db.meta.delete(appLockEnrollmentKey);
    await seedLegacyAppLockPassphrase(ctx, passphrase);
    if (damage === "missing key") await ctx.db.meta.delete("masterKey");
    if (damage === "invalid key") await ctx.db.meta.put({ key: "masterKey", value: {} });
    if (damage === "unreadable ciphertext")
      await ctx.db.secrets.toCollection().modify({ ciphertext: new ArrayBuffer(32) });
    const before = await ctx.db.secrets.toArray();
    const key = await ctx.db.meta.get("masterKey");
    await expect(readAppLockReadiness(ctx, scope)).resolves.toEqual(readiness);
    await expect(assertAppLockAccess(ctx, scope, null)).rejects.toThrow("must be resolved");
    await expect(enrollLocalAppLock(ctx, scope, passphrase, check)).rejects.toThrow();
    expect(await ctx.db.meta.get("masterKey")).toEqual(key);
    expect(await ctx.db.secrets.toArray()).toEqual(before);
  });

  it("preserves duplicate credentials and never accepts either one", async () => {
    await seedLegacyAppLockPassphrase(ctx, passphrase);
    await seedLegacyAppLockPassphrase(ctx, "synthetic-duplicate");
    const records = await ctx.db.secrets.toArray();
    await expect(readAppLockReadiness(ctx, scope)).resolves.toEqual({
      status: "ambiguous",
      cause: "conflicting",
    });
    await expect(verifyLocalAppLock(ctx, scope, passphrase, check)).rejects.toThrow();
    await expect(enrollLocalAppLock(ctx, scope, passphrase, check)).rejects.toThrow();
    expect(await ctx.db.secrets.toArray()).toEqual(records);
  });

  it("blocks an unenrolled marker that contradicts a saved credential", async () => {
    await seedLegacyAppLockPassphrase(ctx, passphrase);
    await ctx.db.meta.put({
      key: appLockEnrollmentKey,
      value: { status: "unenrolled", ownerId: null },
    });
    await expect(verifyLocalAppLock(ctx, scope, passphrase, check)).rejects.toThrow("changed");
    await expect(assertAppLockAccess(ctx, scope, null)).rejects.toThrow("must be resolved");
    expect(await ctx.db.secrets.count()).toBe(1);
  });

  it("commits exactly one enrollment and credential when two connections enroll", async () => {
    const db = new PanamDatabase(scope.databaseName);
    try {
      const results = await Promise.allSettled([
        enrollLocalAppLock(ctx, scope, passphrase, check),
        enrollLocalAppLock(createRepoContext(db), scope, "synthetic-other-tab", check),
      ]);
      expect(results.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
      const rows = await db.secrets.toArray();
      expect(rows).toHaveLength(1);
      expect((await db.meta.get(appLockEnrollmentKey))?.value).toMatchObject({
        credentialId: rows[0]?.id,
      });
    } finally {
      db.close();
    }
  });

  it("fails closed on storage lookup and Web Crypto failures", async () => {
    await enrollLocalAppLock(ctx, scope, passphrase, check);
    vi.spyOn(ctx.db.meta, "get").mockRejectedValueOnce(new Error("synthetic lookup error"));
    await expect(readAppLockReadiness(ctx, scope)).resolves.toEqual({
      status: "failure",
      cause: "storage",
    });
    vi.spyOn(crypto.subtle, "decrypt").mockRejectedValueOnce(
      new DOMException("synthetic failure", "NotSupportedError"),
    );
    await expect(readAppLockReadiness(ctx, scope)).resolves.toEqual({
      status: "failure",
      cause: "crypto",
    });
  });

  it("does not queue, publish or back up enrollment and credentials", async () => {
    const opened = await openDatabase({ name: cloud.databaseName });
    if (!opened.ok) throw new Error(opened.error.message);
    const { db } = opened.value;
    try {
      const repo = createRepoContext(db);
      const publication = await captureWorkspace(repo);
      await db.meta.put({ key: initialDigestKey, value: "synthetic-installed-copy" });
      await enrollLocalAppLock(repo, cloud, passphrase, check);
      expect(await db.meta.where(":id").startsWith(queuePrefix).count()).toBe(0);
      expect(await captureWorkspace(repo)).toEqual(publication);

      // A real financial command after enrollment still only queues financial rows.
      await unitOfWorkFor(db).people.create({ name: "Synthetic person" });
      const commands = await db.meta.where(":id").startsWith(queuePrefix).toArray();
      expect(commands).toHaveLength(1);
      const serialized = [
        JSON.stringify(commands),
        JSON.stringify(await captureWorkspace(repo)),
        await backupRepository(repo).exportJson("v1"),
        await backupRepository(repo).exportJson("v2"),
      ];
      const record = (await secretsService(repo).listByKind("appLock"))[0]!;
      for (const value of serialized) {
        expect(value).not.toContain(appLockEnrollmentKey);
        expect(value).not.toContain(record.id);
        expect(value).not.toContain(passphrase);
        expect(value).not.toContain('"masterKey"');
        expect(value).not.toContain('"ciphertext"');
      }
    } finally {
      db.close();
      await deleteDatabase(cloud.databaseName);
    }
  });
});

describe("same-owner app lock recovery", () => {
  const bound = { ...scope, ownerId };
  const nextPassphrase = "synthetic-replacement-passphrase";
  const nonce = "a".repeat(64);

  async function recoveryAttempt(repo = ctx, target = bound): Promise<AppLockRecoveryAttempt> {
    return { ...target, snapshot: await readAppLockRecoverySnapshot(repo, target), nonce };
  }

  async function enrollOriginal() {
    await legacyWorkspaceOwner(ownerId);
    await enrollLocalAppLock(ctx, bound, passphrase, check);
    return recoveryAttempt();
  }

  it.each([false, true])(
    "replaces only the selected credential (unreadable: %s)",
    async (damaged) => {
      const original = await enrollOriginal();
      const opened = await openDatabase({ name: cloud.databaseName });
      if (!opened.ok) throw new Error(opened.error.message);
      const other = opened.value.db;
      try {
        const repo = createRepoContext(other);
        await other.meta.put({ key: initialDigestKey, value: "b".repeat(64) });
        await enrollLocalAppLock(repo, cloud, passphrase, check);
        const lock = (await secretsService(repo).listByKind("appLock"))[0]!;
        if (damaged) {
          const ciphertext = lock.ciphertext.slice(0);
          new Uint8Array(ciphertext).fill(0);
          await other.secrets.put({ ...lock, ciphertext });
        }
        expect((await readAppLockReadiness(repo, cloud)).status).toBe(
          damaged ? "damaged" : "configured",
        );

        const uow = unitOfWorkFor(other);
        const bank = await uow.accounts.create({
          name: "Recovery fixture bank",
          type: "bank",
          balanceMinor: 29_999,
        });
        const entry = await uow.transactions.create({
          amountMinor: 8_713,
          occurredAt: Date.UTC(2026, 11, 1),
          localDate: "2026-12-01",
          note: "Recovery fixture entry",
          type: "expense",
          accountId: bank.id,
          isSplit: false,
          isLendingRepayment: false,
          isCardPaymentSettlement: false,
        });
        const [command] = await other.meta.where(":id").startsWith(queuePrefix).toArray();
        expect(command).toBeDefined();
        await other.meta.bulkPut([
          { key: parkedPrefix + "fixture", value: command!.value },
          { key: checkpointKey, value: { epoch: ownerId, revision: 73 } },
          { key: conflictKey, value: { reason: "synthetic", revision: 74 } },
        ]);
        const saved = await secretsService(repo).set({
          kind: "pdfStatement",
          refId: bank.id,
          plaintext: "synthetic-pdf-passphrase",
        });
        if (!saved.ok) throw new Error(saved.error.message);
        const unrelated = await other.secrets.get(saved.value.id);
        const ledger = await captureWorkspace(repo);
        const events = await other.events.toArray();
        const unchangedMeta = () =>
          other.meta.filter((row) => row.key !== appLockEnrollmentKey).toArray();
        const before = await unchangedMeta();
        const snapshot = await recoveryAttempt(repo, cloud);
        const fetch = vi
          .spyOn(globalThis, "fetch")
          .mockResolvedValue(new Response(null, { status: 204 }));
        await recoverLocalAppLock(repo, cloud, snapshot, nextPassphrase, {
          check,
          signal: new AbortController().signal,
        });
        expect(fetch).toHaveBeenCalledOnce();
        await expect(assertAppLockAccess(repo, cloud, null)).rejects.toThrow("must be resolved");
        other.close();
        await other.open();
        await expect(verifyLocalAppLock(repo, cloud, passphrase, check)).rejects.toThrow(
          "Incorrect passphrase",
        );
        await expect(verifyLocalAppLock(repo, cloud, nextPassphrase, check)).resolves.toMatchObject(
          { credentialId: lock.id },
        );
        expect(await unchangedMeta()).toEqual(before);
        expect(await other.secrets.get(saved.value.id)).toEqual(unrelated);
        expect(await secretsService(repo).get(saved.value.id)).toEqual({
          ok: true,
          value: "synthetic-pdf-passphrase",
        });
        expect(await captureWorkspace(repo)).toEqual(ledger);
        expect(await other.events.toArray()).toEqual(events);
        expect(await other.transactions.get(entry.id)).toMatchObject({
          accountId: bank.id,
          amountMinor: 8_713,
        });
        expect(await readAppLockRecoverySnapshot(ctx, bound)).toBe(original.snapshot);
        expect(await legacyWorkspaceOwner()).toBe(ownerId);
      } finally {
        other.close();
        await deleteDatabase(cloud.databaseName);
      }
    },
  );

  it("can recover the bound original but rejects another scope and an unbound original", async () => {
    await enrollLocalAppLock(ctx, scope, passphrase, check);
    await expect(readAppLockRecoverySnapshot(ctx, scope)).rejects.toThrow("no verified owner");
    await expect(readAppLockRecoverySnapshot(ctx, bound)).rejects.toThrow("no verified owner");
    await legacyWorkspaceOwner(ownerId);
    await expect(readAppLockRecoverySnapshot(ctx, bound)).rejects.toThrow(
      "enrollment cannot be verified",
    );
    await verifyLocalAppLock(ctx, bound, passphrase, check);
    const attempt = await recoveryAttempt();
    const access = { check, signal: new AbortController().signal };
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(null, { status: 204 }));
    await expect(recoverLocalAppLock(ctx, cloud, attempt, nextPassphrase, access)).rejects.toThrow(
      "changed",
    );
    expect(fetch).not.toHaveBeenCalled();
    await recoverLocalAppLock(ctx, bound, attempt, nextPassphrase, access);
    await expect(verifyLocalAppLock(ctx, bound, nextPassphrase, check)).resolves.toMatchObject(
      bound,
    );
  });

  it("uses the existing device binding to distinguish an owner-namespaced original", async () => {
    const target = { databaseName: `panam-owner-${ownerId}`, ownerId };
    const db = new PanamDatabase(target.databaseName);
    try {
      await db.open();
      const repo = createRepoContext(db);
      await enrollLocalAppLock(repo, target, passphrase, check);
      await expect(readAppLockRecoverySnapshot(repo, target)).rejects.toThrow("no verified owner");
      const originalOwner = "dbd381f2-a96e-441a-84e3-e045476a5252";
      await legacyWorkspaceOwner(originalOwner);
      const attempt = await recoveryAttempt(repo, target);
      vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 204 }));
      await recoverLocalAppLock(repo, target, attempt, nextPassphrase, {
        check,
        signal: new AbortController().signal,
      });
      await expect(verifyLocalAppLock(repo, target, nextPassphrase, check)).resolves.toMatchObject(
        target,
      );
      expect(await legacyWorkspaceOwner()).toBe(originalOwner);
    } finally {
      db.close();
      await deleteDatabase(target.databaseName);
    }
  });

  it.each([undefined, "synthetic-invalid-key"])(
    "preserves ciphertext when the master key is %s",
    async (key) => {
      const attempt = await enrollOriginal();
      if (key === undefined) await ctx.db.meta.delete("masterKey");
      else await ctx.db.meta.put({ key: "masterKey", value: key });
      const before = await Promise.all([ctx.db.meta.toArray(), ctx.db.secrets.toArray()]);
      const fetch = vi.spyOn(globalThis, "fetch");
      const access = { check, signal: new AbortController().signal };
      await expect(
        recoverLocalAppLock(ctx, bound, attempt, nextPassphrase, access),
      ).rejects.toThrow("encryption key is unavailable");
      expect(fetch).not.toHaveBeenCalled();
      expect(await Promise.all([ctx.db.meta.toArray(), ctx.db.secrets.toArray()])).toEqual(before);
    },
  );

  it.each([
    "transaction failure",
    "interrupted local write",
    "expired proof",
    "lost server response",
  ])("preserves the original credential on %s", async (failure) => {
    const attempt = await enrollOriginal();
    const before = await Promise.all([ctx.db.meta.toArray(), ctx.db.secrets.toArray()]);
    const controller = new AbortController();
    const access = { check, signal: controller.signal };
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(null, { status: 204 }));
    if (failure === "expired proof")
      fetch.mockResolvedValue(Response.json({ error: "Verification expired" }, { status: 409 }));
    if (failure === "lost server response")
      fetch.mockRejectedValue(new TypeError("Synthetic transport failure"));
    if (failure === "transaction failure")
      vi.spyOn(ctx.db.meta, "put").mockRejectedValueOnce(new Error("Synthetic write failure"));
    if (failure === "interrupted local write") {
      const put = ctx.db.meta.put.bind(ctx.db.meta);
      vi.spyOn(ctx.db.meta, "put").mockImplementationOnce((row) => {
        controller.abort(new Error("Synthetic page interruption"));
        return put(row);
      });
    }
    await expect(
      recoverLocalAppLock(ctx, bound, attempt, nextPassphrase, access),
    ).rejects.toThrow();
    expect(await Promise.all([ctx.db.meta.toArray(), ctx.db.secrets.toArray()])).toEqual(before);
    await expect(assertAppLockAccess(ctx, bound, null)).rejects.toThrow("must be resolved");
    await expect(verifyLocalAppLock(ctx, bound, passphrase, check)).resolves.toMatchObject(bound);
  });

  it("rechecks the credential snapshot after the server accepts the flow", async () => {
    const attempt = await enrollOriginal();
    const access = { check, signal: new AbortController().signal };
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      await setLocalAppLockEnabled(ctx, bound, false, passphrase, check);
      return new Response(null, { status: 204 });
    });
    const before = await ctx.db.secrets.toArray();
    await expect(recoverLocalAppLock(ctx, bound, attempt, nextPassphrase, access)).rejects.toThrow(
      "enrollment cannot be verified",
    );
    expect(await ctx.db.secrets.toArray()).toEqual(before);
    expect((await ctx.db.meta.get(appLockEnrollmentKey))?.value).toMatchObject({
      status: "disabled",
    });
  });
});

describe("owner-bound device enrollment", () => {
  const bound = { ...scope, ownerId };
  const registered = {
    credentialId: "device-fixture-id",
    publicKey: "synthetic-public-key",
    userHandle: "synthetic-user-handle",
    origin: "https://panam.example",
    rpId: "panam.example",
    counter: 0,
    backupEligible: false,
    backedUp: false,
  };
  const accessFor = (signal = new AbortController().signal) => ({
    signal,
    check: () => signal.throwIfAborted(),
    verifySession: async () => signal.throwIfAborted(),
  });

  beforeEach(async () => {
    await legacyWorkspaceOwner(ownerId);
    await enrollLocalAppLock(ctx, bound, passphrase, check);
    vi.spyOn(deviceAuthentication, "registerDevice").mockResolvedValue(registered);
    vi.spyOn(deviceAuthentication, "authenticateDevice").mockResolvedValue({
      counter: 1,
      backedUp: false,
    });
  });

  it("requires the local passphrase for every enrollment change", async () => {
    const access = accessFor();
    await expect(
      manageAppLockDevice(ctx, bound, "incorrect-fixture", "register", access),
    ).rejects.toThrow("Incorrect passphrase");
    expect(deviceAuthentication.registerDevice).not.toHaveBeenCalled();
    await manageAppLockDevice(ctx, bound, passphrase, "register", access);
    const first = await ctx.db.meta.get(appLockDeviceKey);
    expect(first?.value).toMatchObject({ ...registered, ...bound });
    await expect(
      manageAppLockDevice(ctx, bound, "incorrect-fixture", "remove", access),
    ).rejects.toThrow("Incorrect passphrase");
    expect(await ctx.db.meta.get(appLockDeviceKey)).toEqual(first);

    const grant = await verifyAppLockDevice(ctx, bound, access);
    await expect(assertAppLockAccess(ctx, bound, grant)).resolves.toBeUndefined();
    vi.mocked(deviceAuthentication.registerDevice).mockResolvedValue({
      ...registered,
      credentialId: "replacement-device-id",
    });
    await manageAppLockDevice(ctx, bound, passphrase, "register", access);
    await expect(assertAppLockAccess(ctx, bound, grant)).rejects.toThrow("must be resolved");
    await manageAppLockDevice(ctx, bound, passphrase, "remove", access);
    expect(await ctx.db.meta.get(appLockDeviceKey)).toBeUndefined();
    await expect(verifyLocalAppLock(ctx, bound, passphrase, check)).resolves.toMatchObject(bound);
  });

  it("rejects old credentials and stale authorization before granting access", async () => {
    const access = accessFor();
    await expect(verifyAppLockDevice(ctx, bound, access)).rejects.toThrow("Use your passphrase");
    await manageAppLockDevice(ctx, bound, passphrase, "register", access);
    const existing = await ctx.db.meta.get(appLockDeviceKey);
    await expect(
      verifyAppLockDevice(
        ctx,
        { ...bound, ownerId: "dbd381f2-a96e-441a-84e3-e045476a5252" },
        access,
      ),
    ).rejects.toThrow("owner binding");
    expect(deviceAuthentication.authenticateDevice).not.toHaveBeenCalled();

    const controller = new AbortController();
    const interrupted = accessFor(controller.signal);
    vi.mocked(deviceAuthentication.authenticateDevice).mockImplementationOnce(async () => {
      controller.abort(new Error("Synthetic session changed."));
      return { counter: 1, backedUp: false };
    });
    await expect(verifyAppLockDevice(ctx, bound, interrupted)).rejects.toThrow("session changed");
    expect(await ctx.db.meta.get(appLockDeviceKey)).toEqual(existing);

    vi.mocked(deviceAuthentication.authenticateDevice).mockImplementationOnce(async () => {
      await manageAppLockDevice(ctx, bound, passphrase, "remove", access);
      return { counter: 1, backedUp: false };
    });
    await expect(verifyAppLockDevice(ctx, bound, access)).rejects.toThrow("changed");
    expect(await ctx.db.meta.get(appLockDeviceKey)).toBeUndefined();
  });

  it("preserves but invalidates the device registration on AL1.2c passphrase recovery", async () => {
    const access = accessFor();
    await manageAppLockDevice(ctx, bound, passphrase, "register", access);
    const saved = await ctx.db.meta.get(appLockDeviceKey);
    const snapshot = await readAppLockRecoverySnapshot(ctx, bound);
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 204 }));
    await recoverLocalAppLock(
      ctx,
      bound,
      { ...bound, nonce: "a".repeat(64), snapshot },
      "recovered-fixture",
      access,
    );
    expect(await ctx.db.meta.get(appLockDeviceKey)).toEqual(saved);
    await expect(verifyAppLockDevice(ctx, bound, access)).rejects.toThrow("Use your passphrase");
    await expect(verifyLocalAppLock(ctx, bound, "recovered-fixture", check)).resolves.toMatchObject(
      bound,
    );
  });

  it("keeps device identity and usage metadata local to an installed cache", async () => {
    const opened = await openDatabase({ name: cloud.databaseName });
    if (!opened.ok) throw new Error(opened.error.message);
    const db = opened.value.db;
    try {
      const repo = createRepoContext(db);
      await db.meta.put({ key: initialDigestKey, value: "b".repeat(64) });
      await enrollLocalAppLock(repo, cloud, passphrase, check);
      const data = await captureWorkspace(repo);
      await manageAppLockDevice(repo, cloud, passphrase, "register", accessFor());
      await verifyAppLockDevice(repo, cloud, accessFor());
      expect((await db.meta.get(appLockDeviceKey))?.value).toMatchObject({ counter: 1 });
      expect(await captureWorkspace(repo)).toEqual(data);
      expect(await db.meta.where(":id").startsWith(queuePrefix).count()).toBe(0);
      for (const format of ["v1", "v2"] as const) {
        const backup = await backupRepository(repo).exportJson(format);
        expect(backup).not.toContain(appLockDeviceKey);
        expect(backup).not.toContain(registered.credentialId);
        expect(backup).not.toContain(registered.publicKey);
      }
    } finally {
      db.close();
      await deleteDatabase(cloud.databaseName);
    }
  });
});
