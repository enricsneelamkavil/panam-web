import { newId } from "@/lib/ids";

import { appLockEnrollmentKey, appLockEnrollmentSchema } from "../db/app-lock-enrollment";
import { DB_NAME, PanamDatabase } from "../db/schema";
import { secretsService } from "../secrets/aes";
import { legacyWorkspaceOwner } from "./local-workspace";
import { createRepoContext, type RepoContext } from "./run";
import { cloudDatabaseName } from "./sync-outbox";

const refId = "app-lock";

export type AppLockScope = { databaseName: string; ownerId: string | null };
type Credential = { credentialId: string; revision: string | null };
export type AppLockReadiness =
  | { status: "checking" }
  | { status: "unconfigured"; disabled: Credential | null }
  | ({ status: "configured" } & Credential)
  | { status: "damaged" }
  | { status: "failure"; cause: "storage" | "crypto" }
  | { status: "ambiguous" };

const grantBrand = Symbol();
export type AppLockGrant = Credential &
  AppLockScope & {
    [grantBrand]: true;
    check: () => void;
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
  const [row, records] = await ctx.db.transaction("r", [ctx.db.meta, ctx.db.secrets], () =>
    Promise.all([ctx.db.meta.get(appLockEnrollmentKey), secretsService(ctx).listByKind("appLock")]),
  );
  const parsed = appLockEnrollmentSchema.safeParse(row?.value);
  const enrollment = parsed.success ? parsed.data : null;
  const marker = enrollment && enrollment.status !== "unenrolled" ? enrollment : null;
  return { records, enrollment, marker, malformed: !!row && !parsed.success };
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
  return {
    readiness:
      marker?.status === "disabled"
        ? { status: "unconfigured", disabled: credential }
        : { status: "configured", ...credential },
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
    readiness.revision === grant.revision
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
