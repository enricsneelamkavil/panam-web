import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setAppLockPassphrase } from "@/integrations/app-lock";
import { appLockEnrollmentKey } from "../db/app-lock-enrollment";
import { deleteDatabase, openDatabase } from "../db/open";
import { PanamDatabase } from "../db/schema";
import { secretsService } from "../secrets/aes";
import {
  assertAppLockAccess,
  enrollLocalAppLock,
  readAppLockReadiness,
  setLocalAppLockEnabled,
  verifyLocalAppLock,
} from "./app-lock";
import { backupRepository } from "./backup";
import { captureWorkspace } from "./cloud-workspace";
import { legacyWorkspaceOwner } from "./local-workspace";
import { createRepoContext, type RepoContext } from "./run";
import { initialDigestKey, queuePrefix } from "./sync-outbox";
import { unitOfWorkFor } from "./unit-of-work";

vi.mock("@/lib/app-lock-mode", () => ({ appLockReadinessEnabled: true }));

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
    await expect(readAppLockReadiness(ctx, scope)).resolves.toEqual({ status: "ambiguous" });
    await ctx.db.settings.update("app", { biometricLockEnabled: false });
    await expect(readAppLockReadiness(ctx, scope)).resolves.toEqual({ status: "ambiguous" });
  });

  it("adopts one readable legacy credential after verification, preserving the key and record", async () => {
    await ctx.db.meta.delete(appLockEnrollmentKey);
    await ctx.db.settings.update("app", { biometricLockEnabled: false });
    await setAppLockPassphrase(ctx, passphrase);
    const records = await ctx.db.secrets.toArray();
    const key = await ctx.db.meta.get("masterKey");
    const bound = { ...scope, ownerId };
    await legacyWorkspaceOwner(ownerId);
    await expect(readAppLockReadiness(ctx, scope)).resolves.toEqual({ status: "ambiguous" });
    await expect(readAppLockReadiness(ctx, bound)).resolves.toMatchObject({ status: "configured" });
    await expect(verifyLocalAppLock(ctx, bound, "synthetic-wrong", check)).rejects.toThrow(
      "Incorrect passphrase",
    );
    expect(await ctx.db.meta.get(appLockEnrollmentKey)).toBeUndefined();
    const grant = await verifyLocalAppLock(ctx, bound, passphrase, check);
    expect((await ctx.db.meta.get(appLockEnrollmentKey))?.value).toMatchObject({
      status: "enabled",
      ownerId,
      credentialId: records[0]?.id,
    });
    await expect(assertAppLockAccess(ctx, bound, grant)).resolves.toBeUndefined();
    await expect(assertAppLockAccess(ctx, scope, grant)).rejects.toThrow("must be resolved");
    expect(await ctx.db.secrets.toArray()).toEqual(records);
    expect(await ctx.db.meta.get("masterKey")).toEqual(key);
  });

  it("retains explicit disablement across settings updates and reopening", async () => {
    await enrollLocalAppLock(ctx, scope, passphrase, check);
    const grant = await verifyLocalAppLock(ctx, scope, passphrase, check);
    await setLocalAppLockEnabled(ctx, scope, false, grant, check);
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
    await expect(readAppLockReadiness(ctx, scope)).resolves.toEqual({ status: "damaged" });
  });

  it.each(["missing key", "invalid key", "unreadable ciphertext"])(
    "keeps a legacy credential with %s damaged and preserved",
    async (damage) => {
      await ctx.db.meta.delete(appLockEnrollmentKey);
      await setAppLockPassphrase(ctx, passphrase);
      if (damage === "missing key") await ctx.db.meta.delete("masterKey");
      if (damage === "invalid key") await ctx.db.meta.put({ key: "masterKey", value: {} });
      if (damage === "unreadable ciphertext")
        await ctx.db.secrets.toCollection().modify({ ciphertext: new ArrayBuffer(32) });
      const before = await ctx.db.secrets.toArray();
      const key = await ctx.db.meta.get("masterKey");
      await expect(readAppLockReadiness(ctx, scope)).resolves.toEqual({ status: "damaged" });
      await expect(enrollLocalAppLock(ctx, scope, passphrase, check)).rejects.toThrow();
      expect(await ctx.db.meta.get("masterKey")).toEqual(key);
      expect(await ctx.db.secrets.toArray()).toEqual(before);
    },
  );

  it("preserves duplicate credentials and never accepts either one", async () => {
    await setAppLockPassphrase(ctx, passphrase);
    await setAppLockPassphrase(ctx, "synthetic-duplicate");
    const records = await ctx.db.secrets.toArray();
    await expect(readAppLockReadiness(ctx, scope)).resolves.toEqual({ status: "ambiguous" });
    await expect(verifyLocalAppLock(ctx, scope, passphrase, check)).rejects.toThrow();
    await expect(enrollLocalAppLock(ctx, scope, passphrase, check)).rejects.toThrow();
    expect(await ctx.db.secrets.toArray()).toEqual(records);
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
