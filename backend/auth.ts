import { createHmac, randomBytes } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { betterAuth } from "better-auth";
import { anonymous } from "better-auth/plugins";

import { transaction } from "./db";
import type { BackendEnvironment } from "./env";

export function setupAuth(env: BackendEnvironment, database: Pool) {
  return betterAuth({
    database,
    baseURL: env.BETTER_AUTH_URL,
    basePath: "/api/auth",
    secret: env.BETTER_AUTH_SECRET,
    trustedOrigins: [env.APP_ORIGIN],
    socialProviders: {
      google: {
        clientId: env.GOOGLE_CLIENT_ID,
        clientSecret: env.GOOGLE_CLIENT_SECRET,
        includeGrantedScopes: false,
      },
    },
    account: {
      accountLinking: { enabled: false },
      encryptOAuthTokens: true,
      storeAccountCookie: false,
    },
    databaseHooks: {
      account: {
        create: {
          before: async () => ({ data: { accessToken: null, refreshToken: null, idToken: null } }),
        },
        update: {
          before: async () => ({ data: { accessToken: null, refreshToken: null, idToken: null } }),
        },
      },
    },
    advanced: { useSecureCookies: new URL(env.APP_ORIGIN).protocol === "https:" },
    session: { expiresIn: 7 * 24 * 60 * 60, cookieCache: { enabled: false } },
    onAPIError: { errorURL: `${env.APP_ORIGIN}/login/?auth=failed` },
    logger: { disabled: true },
    plugins: [anonymous({ disableDeleteAnonymousUser: true })],
  });
}

export type Auth = ReturnType<typeof setupAuth>;
export type Session = NonNullable<Awaited<ReturnType<Auth["api"]["getSession"]>>>;

export async function lockIdentity(client: PoolClient, session: Session) {
  const identity = await client.query<{ isAnonymous: boolean }>(
    'SELECT "isAnonymous" FROM public."user" WHERE id = $1 FOR UPDATE',
    [session.user.id],
  );
  const activeSession = await client.query(
    'SELECT id FROM public.session WHERE id = $1 AND "userId" = $2 AND "expiresAt" > now() FOR UPDATE',
    [session.session.id, session.user.id],
  );
  if (!identity.rows[0] || !activeSession.rowCount) throw new HttpError(401, "Sign in again.");
  return identity.rows[0].isAnonymous;
}

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

type OwnerSession = { ownerId: string; guest: boolean; expiresAt: number };

export function currentOwner(authDb: Pool, session: Session): Promise<OwnerSession>;
export function currentOwner(
  authDb: Pool,
  session: Session,
  provision: false,
): Promise<OwnerSession | null>;
export async function currentOwner(authDb: Pool, session: Session, provision = true) {
  return transaction(authDb, async (client) => {
    const guest = await lockIdentity(client, session);
    const { rows } = await client.query<{ owner_id: string; disabled: boolean }>(
      "SELECT owner_id, disabled_at IS NOT NULL AS disabled FROM panam.owner_identities WHERE auth_user_id = $1",
      [session.user.id],
    );
    if (rows[0]?.disabled) throw new HttpError(401, "Sign in again.");
    const expiresAt = new Date(session.session.expiresAt).getTime();
    if (rows[0]) return { ownerId: rows[0].owner_id, guest, expiresAt };
    if (!provision) return null;
    const owner = await client.query<{ id: string }>(
      "INSERT INTO panam.owners DEFAULT VALUES RETURNING id",
    );
    const ownerId = owner.rows[0]!.id;
    await client.query(
      "INSERT INTO panam.owner_identities (auth_user_id, owner_id) VALUES ($1, $2)",
      [session.user.id, ownerId],
    );
    return { ownerId, guest, expiresAt };
  });
}

function recoveryDigest(env: BackendEnvironment, code: string) {
  return createHmac("sha256", Buffer.from(env.GUEST_RECOVERY_HMAC_KEY, "base64url"))
    .update(code)
    .digest();
}

async function issueCode(client: PoolClient, env: BackendEnvironment, ownerId: string) {
  const code = randomBytes(32).toString("base64url");
  await client.query(
    `INSERT INTO panam.guest_recovery (owner_id, digest) VALUES ($1, $2)
      ON CONFLICT (owner_id) DO UPDATE SET digest = excluded.digest, issued_at = now()`,
    [ownerId, recoveryDigest(env, code)],
  );
  return code;
}

export async function rateLimit(authDb: Pool, key: string, limit: number) {
  const { rows } = await authDb.query<{ attempts: number }>(
    `INSERT INTO panam.auth_rate_limits VALUES ($1, 1, now() + interval '15 minutes')
     ON CONFLICT (key) DO UPDATE SET
       attempts = CASE WHEN panam.auth_rate_limits.window_end <= now() THEN 1 ELSE panam.auth_rate_limits.attempts + 1 END,
       window_end = CASE WHEN panam.auth_rate_limits.window_end <= now() THEN excluded.window_end ELSE panam.auth_rate_limits.window_end END
     RETURNING attempts`,
    [key],
  );
  if (rows[0]!.attempts > limit) throw new HttpError(429, "Too many attempts. Try again later.");
}

export async function newRecoveryCode(
  authDb: Pool,
  env: BackendEnvironment,
  session: Session,
  expectedOwner?: string | null,
) {
  const owner = expectedOwner
    ? await currentOwner(authDb, session, false)
    : await currentOwner(authDb, session);
  if (!owner || (expectedOwner && owner.ownerId !== expectedOwner))
    throw new HttpError(409, "The signed-in workspace changed.");
  return transaction(authDb, async (client) => {
    if (!(await lockIdentity(client, session)))
      throw new HttpError(409, "Google manages recovery for this account.");
    return issueCode(client, env, owner.ownerId);
  });
}

export async function recoverGuest(
  authDb: Pool,
  env: BackendEnvironment,
  session: Session,
  code: string,
) {
  await rateLimit(authDb, `guest-recovery:${session.user.id}`, 5);
  return transaction(authDb, async (client) => {
    if (!(await lockIdentity(client, session)))
      throw new HttpError(409, "Use a fresh guest session.");
    const occupied = await client.query(
      "SELECT 1 FROM panam.owner_identities WHERE auth_user_id = $1",
      [session.user.id],
    );
    if (occupied.rowCount) throw new HttpError(409, "Use a fresh guest session.");
    const digest = recoveryDigest(env, code);
    const lookup = await client.query<{ owner_id: string; auth_user_id: string }>(
      `SELECT r.owner_id, i.auth_user_id FROM panam.guest_recovery r
       JOIN panam.owner_identities i ON i.owner_id = r.owner_id AND i.disabled_at IS NULL
       WHERE r.digest = $1`,
      [digest],
    );
    const previous = lookup.rows[0];
    if (!previous) throw new HttpError(400, "Recovery code is invalid or has been used.");
    await client.query('SELECT id FROM public."user" WHERE id = $1 AND "isAnonymous" FOR UPDATE', [
      previous.auth_user_id,
    ]);
    const consumed = await client.query(
      "DELETE FROM panam.guest_recovery WHERE owner_id = $1 AND digest = $2",
      [previous.owner_id, digest],
    );
    if (!consumed.rowCount) throw new HttpError(400, "Recovery code is invalid or has been used.");
    await client.query(
      "UPDATE panam.owner_identities SET disabled_at = now() WHERE auth_user_id = $1",
      [previous.auth_user_id],
    );
    await client.query('DELETE FROM public.session WHERE "userId" = $1', [previous.auth_user_id]);
    await client.query(
      "INSERT INTO panam.owner_identities (auth_user_id, owner_id) VALUES ($1, $2)",
      [session.user.id, previous.owner_id],
    );
    await client.query(
      "INSERT INTO panam.identity_audit (owner_id, event) VALUES ($1, 'guest_recovered')",
      [previous.owner_id],
    );
    return issueCode(client, env, previous.owner_id);
  });
}
