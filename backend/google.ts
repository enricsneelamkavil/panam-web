import { createHash, randomBytes, randomUUID } from "node:crypto";
import { CodeChallengeMethod, OAuth2Client } from "google-auth-library";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";

import { currentOwner, HttpError, lockIdentity, type Session } from "./auth";
import { transaction, withOwner } from "./db";
import { googleRefreshAad, openVaultCredential, sealVaultCredential } from "./vault-credentials";
import type { BackendEnvironment } from "./env";

const GMAIL = "https://www.googleapis.com/auth/gmail.readonly";
type Purpose = "link" | "gmail" | "recovery";

function googleClient(env: BackendEnvironment) {
  return new OAuth2Client({
    clientId: env.GOOGLE_CLIENT_ID,
    clientSecret: env.GOOGLE_CLIENT_SECRET,
    redirectUri: `${env.APP_ORIGIN}/api/integrations/google/callback`,
  });
}

function digest(value: string) {
  return createHash("sha256").update(value).digest();
}

export async function linkedSubject(db: Pool | PoolClient, userId: string) {
  const result = await db.query<{ accountId: string }>(
    'SELECT "accountId" FROM public.account WHERE "userId" = $1 AND "providerId" = \'google\' LIMIT 2',
    [userId],
  );
  if (result.rowCount !== 1)
    throw new HttpError(409, "Sign in with the Google account you want to connect.");
  return result.rows[0]!.accountId;
}

// The supported Google sign-in writer is Better Auth, with account linking disabled.
// The separate guest link writer has always inserted its audit event atomically.
async function recoverySubject(client: PoolClient, session: Session, ownerId: string) {
  if ((await lockIdentity(client, session)) !== false)
    throw new HttpError(403, "App lock recovery is unavailable for this identity.");
  const { rows } = await client.query<{ subject: string; scope: string | null }>(
    `SELECT a."accountId" AS subject, a.scope
       FROM panam.owner_identities i
       JOIN public."user" u ON u.id = i.auth_user_id
       JOIN public.account a ON a."userId" = u.id AND a."providerId" = 'google'
       WHERE i.auth_user_id = $1 AND i.owner_id = $2 AND i.disabled_at IS NULL
         AND u."emailVerified"
         AND NOT EXISTS (SELECT 1 FROM panam.identity_audit h WHERE h.owner_id = i.owner_id)
       LIMIT 2 FOR SHARE OF i, a`,
    [session.user.id, ownerId],
  );
  if (rows.length !== 1 || !rows[0]?.scope?.split(/[,\s]+/).includes("openid"))
    throw new HttpError(403, "App lock recovery is unavailable for this identity.");
  return rows[0].subject;
}

/** A UI capability hint. Recovery start and consume independently verify eligibility. */
export async function canRecoverAppLock(authDb: Pool, session: Session, ownerId: string) {
  try {
    await transaction(authDb, (client) => recoverySubject(client, session, ownerId));
    return true;
  } catch (error) {
    if (error instanceof HttpError && error.status === 403) return false;
    throw error;
  }
}

function invalidRecovery() {
  return new HttpError(
    409,
    "Google verification expired or is no longer valid. Start recovery again.",
  );
}

export function consumeGoogleRecovery(
  authDb: Pool,
  session: Session,
  ownerId: string,
  browserBinding: string,
) {
  return transaction(authDb, async (client) => {
    const subject = await recoverySubject(client, session, ownerId);
    const { rowCount } = await client.query(
      `DELETE FROM panam.google_oauth_states
       WHERE purpose = 'recovery' AND recovery_verified AND expires_at > clock_timestamp()
         AND recovery_owner_id = $1 AND recovery_subject = $2 AND recovery_browser_digest = $3
         AND auth_user_id = $4 AND session_id = $5`,
      [ownerId, subject, digest(browserBinding), session.user.id, session.session.id],
    );
    if (!rowCount) throw invalidRecovery();
  });
}

type GoogleBinding =
  | { purpose: "recovery"; ownerId: string; browserBinding: string }
  | { purpose: "link" | "gmail"; expectedOwner?: string | null; returnToImports?: boolean };

export async function startGoogle(
  authDb: Pool,
  env: BackendEnvironment,
  session: Session,
  binding: GoogleBinding,
) {
  const { purpose } = binding;
  if (binding.purpose !== "recovery") {
    const { expectedOwner } = binding;
    const owner = expectedOwner
      ? await currentOwner(authDb, session, false)
      : await currentOwner(authDb, session);
    if (!owner || (expectedOwner && owner.ownerId !== expectedOwner))
      throw new HttpError(409, "The signed-in workspace changed.");
    if (owner.guest !== (purpose === "link"))
      throw new HttpError(409, "This Google action is unavailable for your session.");
    if (purpose === "gmail") await linkedSubject(authDb, session.user.id);
  }
  const state = randomBytes(32).toString("base64url");
  const verifier = randomBytes(48).toString("base64url");
  const nonce = randomBytes(32).toString("base64url");
  await transaction(authDb, async (client) => {
    const recovery =
      binding.purpose === "recovery"
        ? {
            owner: binding.ownerId,
            subject: await recoverySubject(client, session, binding.ownerId),
            browser: digest(binding.browserBinding),
          }
        : null;
    await client.query("DELETE FROM panam.google_oauth_states WHERE expires_at <= now()");
    if (recovery) {
      await client.query(
        "DELETE FROM panam.google_oauth_states WHERE purpose = 'recovery' AND recovery_owner_id = $1",
        [recovery.owner],
      );
    }
    await client.query(
      `INSERT INTO panam.google_oauth_states
        (digest, auth_user_id, session_id, purpose, verifier, nonce, expires_at, return_to_imports,
         recovery_owner_id, recovery_subject, recovery_browser_digest)
       VALUES ($1, $2, $3, $4, $5, $6, clock_timestamp() + interval '10 minutes', $7, $8, $9, $10)`,
      [
        digest(state),
        session.user.id,
        session.session.id,
        purpose,
        verifier,
        nonce,
        binding.purpose !== "recovery" && Boolean(binding.returnToImports),
        recovery?.owner ?? null,
        recovery?.subject ?? null,
        recovery?.browser ?? null,
      ],
    );
  });
  const client = googleClient(env);
  const url = new URL(
    client.generateAuthUrl({
      scope:
        purpose === "gmail"
          ? ["openid", "email", "profile", GMAIL]
          : ["openid", "email", "profile"],
      state,
      code_challenge: digest(verifier).toString("base64url"),
      code_challenge_method: CodeChallengeMethod.S256,
      ...(purpose === "gmail"
        ? {
            access_type: "offline",
            prompt: "consent",
            include_granted_scopes: true,
            login_hint: session.user.email,
          }
        : { prompt: "select_account" }),
    }),
  );
  url.searchParams.set("nonce", nonce);
  return url.toString();
}

export async function finishGoogle(
  authDb: Pool,
  vaultDb: Pool,
  env: BackendEnvironment,
  session: Session,
  params: URLSearchParams,
  onDestination: (destination: "imports" | "profile" | "link" | "recovery") => void,
) {
  const state = params.get("state");
  const code = params.get("code");
  if (!state || state.length > 100)
    throw new HttpError(400, "Google authorization was cancelled or expired.");
  const stateDigest = digest(state);
  const consent = await transaction(authDb, async (client) => {
    const { rows } = await client.query<{
      purpose: Purpose;
      verifier: string;
      nonce: string;
      return_to_imports: boolean;
      recovery_owner_id: string | null;
      recovery_subject: string | null;
    }>(
      `SELECT purpose, verifier, nonce, return_to_imports, recovery_owner_id, recovery_subject
       FROM panam.google_oauth_states
       WHERE digest = $1 AND auth_user_id = $2 AND session_id = $3 AND expires_at > clock_timestamp()
         AND verifier <> '' FOR UPDATE`,
      [stateDigest, session.user.id, session.session.id],
    );
    const pending = rows[0];
    if (!pending) throw new HttpError(400, "Google authorization was cancelled or expired.");
    // Claim exactly once, while leaving the guest able to cancel before the link commits.
    await client.query(
      pending.purpose !== "gmail"
        ? "UPDATE panam.google_oauth_states SET verifier = '' WHERE digest = $1"
        : "DELETE FROM panam.google_oauth_states WHERE digest = $1",
      [stateDigest],
    );
    return pending;
  });
  onDestination(
    consent.purpose === "gmail"
      ? consent.return_to_imports
        ? "imports"
        : "profile"
      : consent.purpose,
  );
  if (consent.purpose === "link" && params.get("error") === "access_denied") return "link-canceled";
  if (!code || code.length > 4096)
    throw new HttpError(400, "Google authorization was cancelled or expired.");
  const google = googleClient(env);
  const { tokens } = await google.getToken({ code, codeVerifier: consent.verifier });
  if (!tokens.id_token) throw new HttpError(400, "Google identity could not be verified.");
  const identity = (
    await google.verifyIdToken({ idToken: tokens.id_token, audience: env.GOOGLE_CLIENT_ID })
  ).getPayload();
  if (
    !identity ||
    identity.nonce !== consent.nonce ||
    !identity.sub ||
    !identity.email ||
    !identity.email_verified
  ) {
    throw new HttpError(400, "Google identity could not be verified.");
  }

  if (consent.purpose === "recovery") {
    const ownerId = consent.recovery_owner_id;
    if (!ownerId || identity.sub !== consent.recovery_subject)
      throw new HttpError(403, "Use the same Google account you use to sign in.");
    await transaction(authDb, async (client) => {
      if ((await recoverySubject(client, session, ownerId)) !== identity.sub)
        throw invalidRecovery();
      const { rowCount } = await client.query(
        `UPDATE panam.google_oauth_states
         SET recovery_verified = true, nonce = '', expires_at = clock_timestamp() + interval '5 minutes'
         WHERE digest = $1 AND purpose = 'recovery' AND NOT recovery_verified
           AND verifier = '' AND expires_at > clock_timestamp()`,
        [stateDigest],
      );
      if (!rowCount) throw invalidRecovery();
    });
    return "recovery-verified";
  }

  if (consent.purpose === "link") {
    const { ownerId } = await currentOwner(authDb, session);
    await transaction(authDb, async (client) => {
      if (!(await lockIdentity(client, session)))
        throw new HttpError(409, "The guest is already linked.");
      const accepted = await client.query(
        "DELETE FROM panam.google_oauth_states WHERE digest = $1 AND verifier = '' AND expires_at > now()",
        [stateDigest],
      );
      if (!accepted.rowCount)
        throw new HttpError(400, "Google authorization was cancelled or expired.");
      // The provider account and guest upgrade commit together. No financial
      // rows or owner mappings move. A provider collision aborts the upgrade.
      const account = await client.query(
        `INSERT INTO public.account (id, "userId", "providerId", "accountId") VALUES ($1, $2, 'google', $3)
         ON CONFLICT ("providerId", "accountId") DO NOTHING`,
        [randomUUID(), session.user.id, identity.sub],
      );
      if (!account.rowCount)
        throw new HttpError(409, "That Google account already has a Panam identity.");
      try {
        await client.query(
          'UPDATE public."user" SET email = $2, name = $3, "emailVerified" = true, "isAnonymous" = false, "updatedAt" = now() WHERE id = $1',
          [session.user.id, identity.email, identity.name ?? "Panam user"],
        );
      } catch (error) {
        if (
          error &&
          typeof error === "object" &&
          "constraint" in error &&
          error.constraint === "user_email_key"
        )
          throw new HttpError(409, "That Google account conflicts with an existing Panam sign-in.");
        throw error;
      }
      await client.query("DELETE FROM panam.guest_recovery WHERE owner_id = $1", [ownerId]);
      await client.query(
        "INSERT INTO panam.identity_audit (owner_id, event) VALUES ($1, 'google_linked')",
        [ownerId],
      );
      await client.query('DELETE FROM public.session WHERE "userId" = $1', [session.user.id]);
    });
    return "linked";
  }

  const { ownerId, guest } = await currentOwner(authDb, session);
  if (guest || (await linkedSubject(authDb, session.user.id)) !== identity.sub) {
    throw new HttpError(403, "Use the same Google account you use to sign in.");
  }
  const scope =
    tokens.scope ??
    (tokens.access_token && (await google.getTokenInfo(tokens.access_token)).scopes.join(" "));
  const scopes = scope ? scope.split(/\s+/) : [];
  if (!scopes.includes(GMAIL)) throw new HttpError(403, "Gmail read access was not granted.");
  await withOwner(vaultDb, ownerId, async (client) => {
    const { rows: integrations } = await client.query<{ id: string }>(
      `INSERT INTO panam.integrations (owner_id, provider, subject, scopes, status)
       VALUES ($1, 'gmail', $2, $3, 'connected')
       ON CONFLICT (owner_id, provider) DO UPDATE SET
         scopes = excluded.scopes, status = 'connected', updated_at = now()
       WHERE panam.integrations.subject = excluded.subject RETURNING id`,
      [ownerId, identity.sub, scopes],
    );
    const integration = integrations[0];
    if (!integration) throw new HttpError(409, "Gmail is bound to a different Google identity.");
    const saved = await vaultRow(client, integration.id);
    if (tokens.refresh_token) {
      await saveToken(
        client,
        env,
        ownerId,
        integration.id,
        saved?.id ?? randomUUID(),
        tokens.refresh_token,
      );
    } else if (!saved) {
      throw new HttpError(
        409,
        "Google did not return offline access. Reconnect Gmail and grant consent.",
      );
    }
  });
  return "gmail-connected";
}

export function cancelGoogleLink(authDb: Pool, session: Session) {
  return transaction(authDb, async (client) => {
    if (!(await lockIdentity(client, session)))
      throw new HttpError(409, "The guest is already linked.");
    await client.query(
      "DELETE FROM panam.google_oauth_states WHERE purpose = 'link' AND auth_user_id = $1 AND session_id = $2",
      [session.user.id, session.session.id],
    );
  });
}

type VaultRow = { id: string; key_id: string; nonce: Buffer; tag: Buffer; ciphertext: Buffer };

async function vaultRow(client: PoolClient, integrationId: string) {
  const { rows } = await client.query<VaultRow>(
    "SELECT id, key_id, nonce, tag, ciphertext FROM panam.vault_secrets WHERE integration_id = $1 AND purpose = 'google_refresh' FOR UPDATE",
    [integrationId],
  );
  return rows[0];
}

async function saveToken(
  client: PoolClient,
  env: BackendEnvironment,
  ownerId: string,
  integrationId: string,
  id: string,
  token: string,
) {
  const keyId = env.VAULT_ACTIVE_KEY_ID;
  const aad = googleRefreshAad(ownerId, integrationId, id, keyId);
  const { nonce, tag, ciphertext } = sealVaultCredential(token, keyId, env.keys, aad);
  await client.query(
    `INSERT INTO panam.vault_secrets (owner_id, id, integration_id, purpose, key_id, nonce, tag, ciphertext)
     VALUES ($1, $2, $3, 'google_refresh', $4, $5, $6, $7)
     ON CONFLICT (owner_id, id) DO UPDATE SET key_id = excluded.key_id, nonce = excluded.nonce,
       tag = excluded.tag, ciphertext = excluded.ciphertext`,
    [ownerId, id, integrationId, keyId, nonce, tag, ciphertext],
  );
}

const refreshResponse = z.object({
  access_token: z.string().min(1).optional(),
  refresh_token: z.string().min(1).optional(),
  error: z.string().optional(),
});

/** Server-only. Callers must never serialize the returned provider token. */
export async function refreshGmailToken(
  vaultDb: Pool,
  env: BackendEnvironment,
  ownerId: string,
  subject: string,
) {
  return withOwner(vaultDb, ownerId, async (client) => {
    const { rows } = await client.query<{ id: string }>(
      "SELECT id FROM panam.integrations WHERE provider = 'gmail' AND subject = $1 AND status = 'connected' AND $2 = ANY(scopes) FOR UPDATE",
      [subject, GMAIL],
    );
    const integration = rows[0];
    if (!integration) return null;
    const row = await vaultRow(client, integration.id);
    if (!row) return null;
    const bytes = openVaultCredential(
      row,
      env.keys,
      googleRefreshAad(ownerId, integration.id, row.id, row.key_id),
    );
    const original = bytes.toString("utf8");
    bytes.fill(0);
    const response = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      signal: AbortSignal.timeout(8_000),
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: original,
        client_id: env.GOOGLE_CLIENT_ID,
        client_secret: env.GOOGLE_CLIENT_SECRET,
      }),
    });
    const data = refreshResponse.parse(await response.json());
    if (!response.ok) {
      if (data.error !== "invalid_grant") throw new Error("Google refresh failed.");
      await client.query(
        "UPDATE panam.integrations SET status = 'reauthorization_required', updated_at = now() WHERE id = $1",
        [integration.id],
      );
      return null;
    }
    if (!data.access_token) throw new Error("Google refresh did not return an access token.");
    if (data.refresh_token || row.key_id !== env.VAULT_ACTIVE_KEY_ID) {
      await saveToken(client, env, ownerId, integration.id, row.id, data.refresh_token ?? original);
    }
    return data.access_token;
  });
}

export async function checkGmail(
  authDb: Pool,
  vaultDb: Pool,
  env: BackendEnvironment,
  session: Session,
) {
  const { ownerId, guest } = await currentOwner(authDb, session);
  return (
    !guest &&
    Boolean(
      await refreshGmailToken(vaultDb, env, ownerId, await linkedSubject(authDb, session.user.id)),
    )
  );
}

export function gmailConnection(vaultDb: Pool, owner: string, subject: string) {
  return withOwner(vaultDb, owner, async (client) => {
    const {
      rows: [grant],
    } = await client.query<{
      status: "connected" | "reauthorization_required" | "disconnected";
      has_secret: boolean;
    }>(
      `SELECT i.status, EXISTS(
         SELECT 1 FROM panam.vault_secrets WHERE integration_id = i.id AND purpose = 'google_refresh'
       ) AS has_secret FROM panam.integrations i
       WHERE i.provider = 'gmail' AND i.subject = $1 AND $2 = ANY(i.scopes)`,
      [subject, GMAIL],
    );
    if (!grant) return "disconnected";
    return grant.status === "connected" && !grant.has_secret
      ? "reauthorization_required"
      : grant.status;
  });
}
