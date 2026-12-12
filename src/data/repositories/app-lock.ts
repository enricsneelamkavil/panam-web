import Dexie from "dexie";
import { z } from "zod";

import {
  appLockRecoveryRequest,
  checkAppLockRecoveryOnline,
  type AppLockRecoveryAttempt,
} from "@/lib/app-lock-recovery";
import { authenticateDevice, registerDevice } from "@/integrations/device-authentication";
import { newId } from "@/lib/ids";

import { migrationDigest, sha256 } from "../cloud/migration";
import {
  appLockDeviceKey,
  appLockDeviceSchema,
  appLockEnrollmentKey,
  appLockEnrollmentSchema,
  type AppLockDevice,
} from "../db/app-lock-enrollment";
import { DB_NAME, PanamDatabase } from "../db/schema";
import { encryptSecret, readMasterKey, secretsService } from "../secrets/aes";
import { localWorkspaceName } from "./cloud-workspace";
import { legacyWorkspaceOwner } from "./local-workspace";
import { createRepoContext, write, type RepoContext } from "./run";
import { cloudDatabaseName, initialDigestKey } from "./sync-outbox";

const refId = "app-lock";

export type AppLockScope = { databaseName: string; ownerId: string | null };
type Credential = { credentialId: string; revision: string | null };
export type AppLockReadiness =
  | { status: "checking" }
  | { status: "unconfigured"; disabled: Credential | null }
  | ({ status: "configured"; deviceRevision?: string; hasDeviceEnrollment?: true } & Credential)
  | { status: "damaged" }
  | { status: "failure"; cause: "storage" | "crypto" }
  | { status: "ambiguous" };

const grantBrand = Symbol();
export type AppLockGrant = Credential &
  AppLockScope & {
    [grantBrand]: true;
    check: () => void;
    deviceRevision?: string;
  };
type Evidence = Awaited<ReturnType<typeof readEvidence>>;

async function scopeMatches(scope: AppLockScope) {
  if (scope.databaseName === DB_NAME)
    return ((await legacyWorkspaceOwner()) ?? null) === scope.ownerId;
  return (
    scope.ownerId !== null &&
    [cloudDatabaseName(scope.ownerId), `panam-owner-${scope.ownerId}`].includes(scope.databaseName)
  );
}

async function readEvidence(ctx: RepoContext) {
  const [row, records, deviceRow] = await ctx.db.transaction(
    "r",
    [ctx.db.meta, ctx.db.secrets],
    () =>
      Promise.all([
        ctx.db.meta.get(appLockEnrollmentKey),
        secretsService(ctx).listByKind("appLock"),
        ctx.db.meta.get(appLockDeviceKey),
      ]),
  );
  const parsed = appLockEnrollmentSchema.safeParse(row?.value);
  const enrollment = parsed.success ? parsed.data : null;
  const marker = enrollment && enrollment.status !== "unenrolled" ? enrollment : null;
  return { records, enrollment, marker, deviceRow, malformed: !!row && !parsed.success };
}

function deviceBelongs(device: AppLockDevice, scope: AppLockScope) {
  return device.ownerId === scope.ownerId && device.databaseName === scope.databaseName;
}

async function inspect(
  ctx: RepoContext,
  scope: AppLockScope,
): Promise<{ readiness: AppLockReadiness; evidence?: Evidence; plaintext?: string }> {
  try {
    if (ctx.db.name !== scope.databaseName) return { readiness: { status: "ambiguous" } };
    const [result, bound] = await Promise.all([inspectRecords(ctx, scope), scopeMatches(scope)]);
    return bound ? result : { readiness: { status: "ambiguous" } };
  } catch {
    return { readiness: { status: "failure", cause: "storage" } };
  }
}

async function inspectRecords(
  ctx: RepoContext,
  scope: AppLockScope,
): Promise<{ readiness: AppLockReadiness; evidence?: Evidence; plaintext?: string }> {
  const evidence = await readEvidence(ctx);
  const { records, enrollment, marker, malformed } = evidence;
  if (malformed || records.length > 1) return { readiness: { status: "ambiguous" } };
  if (
    marker &&
    marker.ownerId !== scope.ownerId &&
    !(marker.ownerId === null && scope.databaseName === DB_NAME)
  )
    return { readiness: { status: "ambiguous" } };
  const record = records[0];
  if (marker && record?.id !== marker.credentialId) return { readiness: { status: "damaged" } };
  if (!record)
    return {
      readiness: enrollment ? { status: "unconfigured", disabled: null } : { status: "ambiguous" },
    };
  if (record.refId !== refId) return { readiness: { status: "ambiguous" } };
  const secret = await secretsService(ctx).get(record.id);
  if (!secret.ok)
    return {
      readiness:
        secret.error.code === "secret.crypto-unavailable"
          ? { status: "failure", cause: "crypto" }
          : { status: "damaged" },
    };
  if (secret.value.length < 6) return { readiness: { status: "damaged" } };
  const credential = { credentialId: record.id, revision: marker?.revision ?? null };
  const device = appLockDeviceSchema.safeParse(evidence.deviceRow?.value).data;
  const bound = device && deviceBelongs(device, scope);
  return {
    readiness:
      marker?.status === "disabled"
        ? { status: "unconfigured", disabled: credential }
        : {
            status: "configured",
            ...credential,
            ...(bound ? { hasDeviceEnrollment: true } : {}),
            ...(bound &&
            marker?.ownerId === scope.ownerId &&
            marker.revision === device.lockRevision
              ? { deviceRevision: device.revision }
              : {}),
          },
    evidence,
    plaintext: secret.value,
  };
}

export async function withAppLockDatabase<T>(
  databaseName: string,
  action: (ctx: RepoContext) => Promise<T>,
) {
  const db = new PanamDatabase(databaseName);
  try {
    return await action(createRepoContext(db));
  } finally {
    db.close();
  }
}

export async function readAppLockReadiness(ctx: RepoContext, scope: AppLockScope) {
  return (await inspect(ctx, scope)).readiness;
}

export function appLockGrantMatches(grant: AppLockGrant | null, readiness: AppLockReadiness) {
  return (
    !!grant &&
    readiness.status === "configured" &&
    readiness.credentialId === grant.credentialId &&
    readiness.revision === grant.revision &&
    (grant.deviceRevision === undefined || readiness.deviceRevision === grant.deviceRevision)
  );
}

export async function assertAppLockAccess(
  ctx: RepoContext,
  scope: AppLockScope,
  grant: AppLockGrant | null | undefined,
) {
  const readiness = await readAppLockReadiness(ctx, scope);
  if (readiness.status === "unconfigured") return;
  if (
    grant?.[grantBrand] &&
    grant.databaseName === scope.databaseName &&
    grant.ownerId === scope.ownerId &&
    appLockGrantMatches(grant, readiness)
  ) {
    grant.check();
    return;
  }
  throw new Error("Local protection must be resolved before opening this workspace.");
}

function changed() {
  return new Error("Local protection changed. Check it again.");
}

async function writeEnrollment(
  ctx: RepoContext,
  scope: AppLockScope,
  credential: Credential,
  status: "enabled" | "disabled",
  check: () => void,
) {
  if (!(await scopeMatches(scope))) throw changed();
  return ctx.db.transaction("rw", [ctx.db.meta, ctx.db.secrets], async () => {
    const { records, marker, malformed } = await readEvidence(ctx);
    check();
    const [record] = records;
    if (
      malformed ||
      records.length !== 1 ||
      record?.id !== credential.credentialId ||
      record.refId !== refId ||
      (marker?.revision ?? null) !== credential.revision ||
      (marker?.ownerId != null && marker.ownerId !== scope.ownerId)
    )
      throw changed();
    const revision = newId();
    await ctx.db.meta.put({
      key: appLockEnrollmentKey,
      value: { status, ownerId: scope.ownerId, credentialId: credential.credentialId, revision },
    });
    return revision;
  });
}

export async function verifyLocalAppLock(
  ctx: RepoContext,
  scope: AppLockScope,
  passphrase: string,
  check: () => void,
): Promise<AppLockGrant> {
  const { readiness, plaintext, evidence } = await inspect(ctx, scope);
  check();
  if (readiness.status !== "configured") throw changed();
  if (plaintext !== passphrase) throw new Error("Incorrect passphrase.");
  const revision =
    !evidence?.marker || evidence.marker.ownerId !== scope.ownerId
      ? await writeEnrollment(ctx, scope, readiness, "enabled", check)
      : readiness.revision;
  check();
  return { ...scope, credentialId: readiness.credentialId, revision, [grantBrand]: true, check };
}

export async function enrollLocalAppLock(
  ctx: RepoContext,
  scope: AppLockScope,
  passphrase: string,
  check: () => void,
) {
  if (passphrase.length < 6) throw new Error("Passphrase must be at least six characters.");
  const readiness = await readAppLockReadiness(ctx, scope);
  check();
  if (readiness.status !== "unconfigured" || readiness.disabled) throw changed();
  const result = await secretsService(ctx).set(
    { kind: "appLock", refId, plaintext: passphrase },
    async (credentialId) => {
      const { records, enrollment } = await readEvidence(ctx);
      check();
      if (records.length || enrollment?.status !== "unenrolled") throw changed();
      await ctx.db.meta.put({
        key: appLockEnrollmentKey,
        value: { status: "enabled", ownerId: scope.ownerId, credentialId, revision: newId() },
      });
    },
  );
  if (!result.ok) throw new Error("Could not save the passphrase on this device.");
}

export async function setLocalAppLockEnabled(
  ctx: RepoContext,
  scope: AppLockScope,
  enabled: boolean,
  grant: AppLockGrant | null,
  check: () => void,
) {
  const readiness = await readAppLockReadiness(ctx, scope);
  check();
  if (!enabled) grant?.check();
  const credential = enabled
    ? readiness.status === "unconfigured" && readiness.disabled
    : readiness.status === "configured" &&
      grant?.[grantBrand] &&
      grant.databaseName === scope.databaseName &&
      grant.ownerId === scope.ownerId &&
      appLockGrantMatches(grant, readiness) &&
      readiness;
  if (!credential) throw changed();
  await writeEnrollment(ctx, scope, credential, enabled ? "enabled" : "disabled", check);
}

export function supportsAppLockRecovery(
  scope: AppLockScope,
): scope is AppLockScope & { ownerId: string } {
  return (
    scope.ownerId !== null &&
    [DB_NAME, cloudDatabaseName(scope.ownerId), `panam-owner-${scope.ownerId}`].includes(
      scope.databaseName,
    )
  );
}

async function checkOwnerBoundWorkspace(ctx: RepoContext, scope: AppLockScope) {
  if (ctx.db.name === scope.databaseName && supportsAppLockRecovery(scope)) {
    if (scope.databaseName === cloudDatabaseName(scope.ownerId)) return;
    const owner = z.uuid().safeParse(await legacyWorkspaceOwner());
    if (owner.success && scope.databaseName === localWorkspaceName(scope.ownerId, owner.data))
      return;
  }
  throw new Error("This workspace has no verified owner binding.");
}

async function readOwnerLockCredential(ctx: RepoContext, scope: AppLockScope) {
  const cloud = scope.ownerId !== null && scope.databaseName === cloudDatabaseName(scope.ownerId);
  const installed = cloud ? (await ctx.db.meta.get(initialDigestKey))?.value : null;
  const { marker, records, deviceRow } = await readEvidence(ctx);
  const [record] = records;
  if (
    (cloud && !migrationDigest.safeParse(installed).success) ||
    marker?.status !== "enabled" ||
    marker.ownerId !== scope.ownerId ||
    records.length !== 1 ||
    record?.id !== marker.credentialId ||
    record.refId !== refId ||
    Object.prototype.toString.call(record.ciphertext) !== "[object ArrayBuffer]" ||
    Object.prototype.toString.call(record.iv) !== "[object Uint8Array]"
  )
    throw new Error("This app-lock enrollment cannot be verified.");
  const key = await readMasterKey(ctx.db);
  if (!key.ok || !key.value)
    throw new Error("The existing encryption key is unavailable. The passphrase was not changed.");
  return { marker, record, key: key.value, installed, deviceRow };
}

async function lockCredentialSnapshot({
  marker,
  record,
  installed,
}: Awaited<ReturnType<typeof readOwnerLockCredential>>) {
  const ciphertext = await sha256(new Uint8Array(record.ciphertext));
  return sha256(
    new TextEncoder().encode(
      JSON.stringify([
        marker.ownerId,
        marker.credentialId,
        marker.revision,
        installed,
        record.createdAt,
        Array.from(record.iv),
        ciphertext,
      ]),
    ),
  );
}

export async function readAppLockRecoverySnapshot(ctx: RepoContext, scope: AppLockScope) {
  await checkOwnerBoundWorkspace(ctx, scope);
  const evidence = await ctx.db.transaction("r", [ctx.db.meta, ctx.db.secrets], () =>
    readOwnerLockCredential(ctx, scope),
  );
  return lockCredentialSnapshot(evidence);
}

export type AppLockDeviceAccess = {
  signal: AbortSignal;
  check: () => void;
  verifySession: () => Promise<void>;
};

function readDeviceEnrollment(row: Evidence["deviceRow"], scope: AppLockScope) {
  if (!row) return null;
  const parsed = appLockDeviceSchema.safeParse(row.value);
  if (!parsed.success || !deviceBelongs(parsed.data, scope))
    throw new Error("The saved device enrollment could not be verified.");
  return parsed.data;
}

async function deviceState(ctx: RepoContext, scope: AppLockScope) {
  await checkOwnerBoundWorkspace(ctx, scope);
  const current = await ctx.db.transaction("r", [ctx.db.meta, ctx.db.secrets], () =>
    readOwnerLockCredential(ctx, scope),
  );
  return {
    connection: ctx.db.backendDB(),
    credentialId: current.record.id,
    lockRevision: current.marker.revision,
    lockSnapshot: await lockCredentialSnapshot(current),
    device: readDeviceEnrollment(current.deviceRow, scope),
  };
}

async function updateDevice(
  ctx: RepoContext,
  scope: AppLockScope,
  before: Awaited<ReturnType<typeof deviceState>>,
  next: AppLockDevice | null,
  access: AppLockDeviceAccess,
) {
  await access.verifySession();
  await checkOwnerBoundWorkspace(ctx, scope);
  await writeWithAppLockSignal(ctx, access.signal, async () => {
    access.check();
    if (ctx.db.backendDB() !== before.connection) throw changed();
    const current = await readOwnerLockCredential(ctx, scope);
    if (
      (await Dexie.waitFor(lockCredentialSnapshot(current))) !== before.lockSnapshot ||
      JSON.stringify(readDeviceEnrollment(current.deviceRow, scope)) !==
        JSON.stringify(before.device)
    )
      throw changed();
    access.check();
    if (next) await ctx.db.meta.put({ key: appLockDeviceKey, value: next });
    else await ctx.db.meta.delete(appLockDeviceKey);
    access.check();
  });
  access.check();
}

export async function manageAppLockDevice(
  ctx: RepoContext,
  scope: AppLockScope,
  passphrase: string,
  action: "register" | "remove",
  access: AppLockDeviceAccess,
) {
  if (!supportsAppLockRecovery(scope))
    throw new Error("Device authentication requires an owner-bound workspace.");
  await access.verifySession();
  await checkOwnerBoundWorkspace(ctx, scope);
  const grant = await verifyLocalAppLock(ctx, scope, passphrase, access.check);
  const before = await deviceState(ctx, scope);
  if (grant.credentialId !== before.credentialId || grant.revision !== before.lockRevision)
    throw changed();
  access.check();
  const next =
    action === "register"
      ? appLockDeviceSchema.parse({
          ...(await registerDevice(access.signal)),
          ...scope,
          revision: newId(),
          lockRevision: before.lockRevision,
          lockSnapshot: before.lockSnapshot,
        })
      : null;
  await updateDevice(ctx, scope, before, next, access);
}

export async function verifyAppLockDevice(
  ctx: RepoContext,
  scope: AppLockScope,
  access: AppLockDeviceAccess,
): Promise<AppLockGrant> {
  await access.verifySession();
  const before = await deviceState(ctx, scope);
  const { device } = before;
  if (
    !device ||
    device.lockSnapshot !== before.lockSnapshot ||
    device.lockRevision !== before.lockRevision ||
    (await readAppLockReadiness(ctx, scope)).status !== "configured"
  )
    throw new Error("Use your passphrase to unlock and enroll this device.");
  access.check();
  const verified = await authenticateDevice(device, access.signal);
  await updateDevice(ctx, scope, before, { ...device, ...verified }, access);
  return {
    ...scope,
    credentialId: before.credentialId,
    revision: before.lockRevision,
    deviceRevision: device.revision,
    [grantBrand]: true,
    check: access.check,
  };
}

async function writeWithAppLockSignal(
  ctx: RepoContext,
  signal: AbortSignal,
  work: () => Promise<void>,
) {
  let abort: (() => void) | undefined;
  try {
    await write(ctx, async () => {
      signal.throwIfAborted();
      const tx = Dexie.currentTransaction!;
      abort = () => {
        try {
          tx.abort();
        } catch (error) {
          if (!(error instanceof DOMException) || error.name !== "InvalidStateError") throw error;
        }
      };
      signal.addEventListener("abort", abort, { once: true });
      await work();
    });
  } finally {
    if (abort) signal.removeEventListener("abort", abort);
  }
}

export async function recoverLocalAppLock(
  ctx: RepoContext,
  scope: AppLockScope,
  attempt: AppLockRecoveryAttempt,
  passphrase: string,
  access: { signal: AbortSignal; check: () => void },
) {
  if (passphrase.length < 6) throw new Error("Passphrase must be at least six characters.");
  const { signal } = access;
  const check = () => {
    signal.throwIfAborted();
    access.check();
    checkAppLockRecoveryOnline();
  };
  check();
  if (
    attempt.ownerId !== scope.ownerId ||
    attempt.databaseName !== scope.databaseName ||
    attempt.snapshot !== (await readAppLockRecoverySnapshot(ctx, scope))
  )
    throw changed();
  const connection = ctx.db.backendDB();
  check();
  await appLockRecoveryRequest("consume", attempt, signal);
  await checkOwnerBoundWorkspace(ctx, scope);

  // Keep just the local crypto work alive inside the write transaction so the
  // credential snapshot, installed-cache marker and encryption key cannot change under it.
  await writeWithAppLockSignal(ctx, signal, async () => {
    check();
    if (ctx.db.backendDB() !== connection) throw changed();
    const evidence = await readOwnerLockCredential(ctx, scope);
    if ((await Dexie.waitFor(lockCredentialSnapshot(evidence))) !== attempt.snapshot)
      throw changed();
    const encrypted = await Dexie.waitFor(encryptSecret(evidence.key, passphrase));
    check();
    await ctx.db.secrets.put({ ...evidence.record, ...encrypted });
    await ctx.db.meta.put({
      key: appLockEnrollmentKey,
      value: { ...evidence.marker, revision: newId() },
    });
    check();
  });
}
