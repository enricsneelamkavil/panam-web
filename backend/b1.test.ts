import {
  createHash,
  createHmac,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
  sign,
} from "node:crypto";
import {
  LoginTicket,
  OAuth2Client,
  type VerifyIdTokenOptions,
  type GetTokenOptions,
  type Credentials,
} from "google-auth-library";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { pool, transaction, withOwner } from "./db";
import { backendEnvironment } from "./env";
import { createApi } from "./index";

const database = process.env.PANAM_B1_TEST_DATABASE;
const origin = "https://panam-b1.invalid";
const testKey = randomBytes(32).toString("base64url");

describe.skipIf(!database)("B1 with isolated PostgreSQL", () => {
  function role(name: string) {
    const url = new URL(database!);
    url.username = name;
    url.password = "";
    if (!url.pathname.startsWith("/panam_b1_") || url.hostname !== "127.0.0.1") {
      throw new Error("These tests require a local panam_b1_* database.");
    }
    return url.toString();
  }

  let api: ReturnType<typeof createApi>;
  let env: ReturnType<typeof backendEnvironment>;
  let app: ReturnType<typeof pool>;
  let ledger: ReturnType<typeof pool>;
  let identityDb: ReturnType<typeof pool>;
  const syntheticGoogleSubject = () => `b1-${randomUUID()}`;

  beforeAll(() => {
    env = backendEnvironment({
      APP_ORIGIN: origin,
      BETTER_AUTH_URL: origin,
      BETTER_AUTH_SECRET: testKey,
      PANAM_DATABASE_URL: role("panam_b1_app"),
      AUTH_DATABASE_URL: role("panam_b1_auth"),
      VAULT_DATABASE_URL: role("panam_b1_vault"),
      GUEST_RECOVERY_HMAC_KEY: testKey,
      VAULT_KEYS_JSON: JSON.stringify({ v1: testKey }),
      VAULT_ACTIVE_KEY_ID: "v1",
      GOOGLE_CLIENT_ID: "b1-synthetic",
      GOOGLE_CLIENT_SECRET: "b1-synthetic",
      AWS_ENDPOINT_URL_S3: "https://storage.invalid",
      AWS_REGION: "ap-southeast-1",
      AWS_ACCESS_KEY_ID: "synthetic",
      AWS_SECRET_ACCESS_KEY: "synthetic",
      PANAM_PRIVATE_BUCKET: "panam-private",
      PANAM_GMAIL_VERIFICATION: "locked",
    });
    api = createApi(env);
    app = pool(env.PANAM_DATABASE_URL);
    identityDb = pool(env.AUTH_DATABASE_URL);
    ledger = pool(role("panam_b1_test_writer"));
  });
  afterEach(() => vi.restoreAllMocks());
  afterAll(async () => {
    if (api) await Promise.all([api.close(), app.end(), ledger.end(), identityDb.end()]);
  });

  function call(
    path: string,
    cookie?: string,
    body?: object,
    requestOrigin = origin,
    target = api,
  ) {
    return target.fetch(
      new Request(`https://function.invalid${path}`, {
        method: body ? "POST" : "GET",
        headers: {
          ...(cookie ? { cookie } : {}),
          ...(body ? { origin: requestOrigin, "content-type": "application/json" } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      }),
    );
  }

  async function guest() {
    const response = await call("/api/auth/sign-in/anonymous", undefined, {});
    expect(response.status).toBe(204);
    const cookie = response.headers
      .getSetCookie()
      .find((value) => value.startsWith("__Secure-") && value.includes("session_token="));
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    expect(cookie).not.toMatch(/Domain=/i);
    const pair = cookie!.split(";")[0]!;
    expect(await response.text()).toBe("");
    return pair;
  }

  async function owner(cookie: string) {
    const response = await call("/api/session", cookie);
    expect(response.status).toBe(200);
    const { ownerId, guest, expiresAt, appLockRecoveryEligible } = (await response.json()) as {
      ownerId: string;
      guest: boolean;
      expiresAt: number;
      appLockRecoveryEligible: boolean;
    };
    expect(Number.isSafeInteger(expiresAt)).toBe(true);
    return { ownerId, guest, expiresAt, appLockRecoveryEligible };
  }

  async function simulateConsent(
    cookie: string,
    purpose: "link" | "gmail",
    subject: string,
    scope?: string,
  ) {
    const response = await call(`/api/google/${purpose}`, cookie, {});
    expect(response.status).toBe(200);
    const authorization = new URL((await response.json()).url);
    expect(authorization.searchParams.get("code_challenge_method")).toBe("S256");
    expect(authorization.searchParams.get("redirect_uri")).toBe(
      `${origin}/api/integrations/google/callback`,
    );
    expect(authorization.searchParams.get("access_type")).toBe(
      purpose === "gmail" ? "offline" : null,
    );
    return mockGoogleExchange(authorization, subject, scope);
  }

  function mockGoogleExchange(
    authorization: URL,
    subject: string,
    scope?: string,
    nonce = authorization.searchParams.get("nonce")!,
  ) {
    const oauth: {
      getToken(options: GetTokenOptions): Promise<{ tokens: Credentials }>;
      verifyIdToken(options: VerifyIdTokenOptions): Promise<LoginTicket>;
    } = OAuth2Client.prototype;
    vi.spyOn(oauth, "getToken").mockResolvedValue({
      tokens: {
        id_token: "mock",
        ...(scope ? { scope } : {}),
        refresh_token: "synthetic-provider-refresh",
      },
    });
    vi.spyOn(oauth, "verifyIdToken").mockResolvedValue(
      new LoginTicket("mock", {
        iss: "https://accounts.google.com",
        sub: subject,
        aud: "b1-synthetic",
        iat: 1,
        exp: 2,
        nonce,
        email: `${subject}@example.invalid`,
        name: "Synthetic B1",
        email_verified: true,
      }),
    );
    return `/api/integrations/google/callback?state=${authorization.searchParams.get("state")}&code=mock-code`;
  }

  async function recovery(
    action: "start" | "consume",
    cookie: string,
    ownerId: string,
    binding: string,
  ) {
    return api.fetch(
      new Request(`https://function.invalid/api/app-lock/recovery/${action}`, {
        method: "POST",
        headers: {
          origin,
          cookie,
          "x-panam-workspace-owner": ownerId,
          "x-panam-recovery-binding": binding,
        },
      }),
    );
  }

  async function recoveryStart(cookie: string, ownerId: string) {
    const binding = randomBytes(32).toString("hex");
    const response = await recovery("start", cookie, ownerId, binding);
    expect(response.status).toBe(200);
    const authorization = new URL((await response.json()).url);
    expect(authorization.searchParams.get("code_challenge_method")).toBe("S256");
    expect(authorization.searchParams.get("access_type")).toBeNull();
    return { authorization, binding };
  }

  // Signed synthetic response through the real Better Auth Google callback.
  async function loginGoogle(subject: string) {
    const signIn = await call("/api/auth/sign-in/social", undefined, {});
    const authorization = new URL((await signIn.json()).url);
    const stateCookie = signIn.headers
      .getSetCookie()
      .map((value) => value.split(";")[0])
      .join("; ");
    const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const kid = randomUUID();
    const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const now = Math.floor(Date.now() / 1000);
    const unsigned = [
      encode({ alg: "RS256", kid }),
      encode({
        iss: "https://accounts.google.com",
        aud: "b1-synthetic",
        sub: subject,
        iat: now,
        exp: now + 300,
        nonce: authorization.searchParams.get("nonce"),
        email: `${subject}@example.invalid`,
        email_verified: true,
        name: "Synthetic B1",
      }),
    ].join(".");
    const token = `${unsigned}.${sign("sha256", Buffer.from(unsigned), keys.privateKey).toString("base64url")}`;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = input instanceof Request ? input.url : input.toString();
      if (url === "https://oauth2.googleapis.com/token") {
        return Response.json({
          id_token: token,
          access_token: "synthetic-login-access",
          refresh_token: "synthetic-login-refresh",
          expires_in: 3600,
          token_type: "Bearer",
          scope: "openid email profile",
        });
      }
      if (url === "https://www.googleapis.com/oauth2/v3/certs") {
        return Response.json({
          keys: [{ ...keys.publicKey.export({ format: "jwk" }), kid, alg: "RS256" }],
        });
      }
      throw new Error("Unexpected test network request.");
    });
    const login = await call(
      `/api/auth/callback/google?state=${authorization.searchParams.get("state")}&code=mock`,
      stateCookie,
    );
    vi.mocked(globalThis.fetch).mockRestore();
    expect(login.headers.get("location")).toBe(`${origin}/login/`);
    return login.headers
      .getSetCookie()
      .find((value) => value.includes("session_token="))!
      .split(";")[0]!;
  }

  it("keeps the server session fixed at seven days without renewing after the update age", async () => {
    const day = 24 * 60 * 60 * 1000;
    const before = Date.now();
    const cookie = await guest();
    const issued = await owner(cookie);
    expect(issued.expiresAt).toBeGreaterThanOrEqual(before + 7 * day);
    expect(issued.expiresAt).toBeLessThanOrEqual(Date.now() + 7 * day);

    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(issued.expiresAt - 6 * day + 1_000);
      expect(await owner(cookie)).toEqual(issued);
      vi.setSystemTime(issued.expiresAt + 1);
      expect((await call("/api/session", cookie)).status).toBe(401);
    } finally {
      vi.useRealTimers();
    }
  });

  it("issues cookie-only sessions, rejects foreign origins, blocks raw auth methods and revokes on logout", async () => {
    expect((await call("/api/session")).status).toBe(401);
    expect(
      (await call("/api/auth/sign-in/anonymous", undefined, {}, "https://bystander.invalid"))
        .status,
    ).toBe(403);
    const cookie = await guest();
    expect((await owner(cookie)).guest).toBe(true);
    expect((await call("/api/auth/get-access-token", cookie, {})).status).toBe(404);
    expect((await call("/api/auth/get-session", cookie)).status).toBe(404);
    expect((await call("/api/auth/sign-out", cookie, {})).status).toBe(204);
    expect((await call("/api/session", cookie)).status).toBe(401);
    const signIn = await call("/api/auth/sign-in/social", undefined, {});
    expect(signIn.status).toBe(200);
    expect(Object.keys(await signIn.clone().json())).toEqual(["url"]);
    const redirect = new URL((await signIn.json()).url);
    expect(redirect.searchParams.get("redirect_uri")).toBe(`${origin}/api/auth/callback/google`);
  });

  it.each(["expires", "is revoked by guest recovery"])(
    "requires explicit recovery when a guest session %s before its browser cookie",
    async (cause) => {
      const stale = await guest();
      const original = await owner(stale);
      const { code } = await (await call("/api/guest/recovery-code", stale, {})).json();
      let recoveryCode = code;
      if (cause === "expires") {
        await identityDb.query(
          `UPDATE public.session SET "expiresAt" = now() - interval '1 second'
           WHERE "userId" = (SELECT auth_user_id FROM panam.owner_identities WHERE owner_id = $1)`,
          [original.ownerId],
        );
      } else {
        const recovered = await call("/api/guest/recover", await guest(), { code });
        expect(recovered.status).toBe(200);
        recoveryCode = (await recovered.json()).code;
      }
      expect((await call("/api/session", stale)).status).toBe(401);

      const signup = await call("/api/auth/sign-in/anonymous", stale, {});
      expect({ status: signup.status, changedCookie: signup.headers.has("set-cookie") }).toEqual({
        status: 409,
        changedCookie: false,
      });

      expect((await call("/api/auth/sign-out", stale, {})).status).toBe(204);
      const fresh = await guest();
      expect((await call("/api/guest/recover", fresh, { code: recoveryCode })).status).toBe(200);
      expect(await owner(fresh)).toMatchObject({ ownerId: original.ownerId, guest: true });
    },
  );

  it("recovers a guest atomically with a one-time code and revokes the previous identity", async () => {
    const original = await guest();
    const { ownerId } = await owner(original);
    const { code } = await (await call("/api/guest/recovery-code", original, {})).json();
    const replacement = await guest();
    const recovered = await call("/api/guest/recover", replacement, { code });
    expect(recovered.status).toBe(200);
    expect((await recovered.json()).code).not.toBe(code);
    expect((await owner(replacement)).ownerId).toBe(ownerId);
    expect((await call("/api/session", original)).status).toBe(401);
    expect((await call("/api/guest/recover", await guest(), { code })).status).toBe(400);
  });

  it("retires old-key codes, preserves guest sessions and replaces the digest under the new key", async () => {
    const original = await guest();
    const workspace = await owner(original);
    const issuePath = "/api/guest/recovery-code";
    const recoverPath = "/api/guest/recover";
    const oldIssue = await call(issuePath, original, {});
    expect(oldIssue.status).toBe(200);
    const oldCode: string = (await oldIssue.json()).code;
    const newKey = randomBytes(32).toString("base64url");
    const rotated = createApi({ ...env, GUEST_RECOVERY_HMAC_KEY: newKey });
    const rotatedCall = (path: string, cookie?: string, body?: object) =>
      call(path, cookie, body, origin, rotated);
    try {
      const candidate = await guest();
      expect((await rotatedCall(recoverPath, candidate, { code: oldCode })).status).toBe(400);
      const session = await rotatedCall("/api/session", original);
      expect(session.status).toBe(200);
      expect(await session.json()).toMatchObject(workspace);

      const issue = await rotatedCall(issuePath, original, {});
      expect(issue.status).toBe(200);
      expect(issue.headers.get("cache-control")).toContain("no-store");
      const code: string = (await issue.json()).code;
      const digest = createHmac("sha256", Buffer.from(newKey, "base64url")).update(code).digest();
      const stored = await identityDb.query<{ matches: boolean }>(
        "SELECT digest = $2 AS matches FROM panam.guest_recovery WHERE owner_id = $1",
        [workspace.ownerId, digest],
      );
      expect(stored.rows).toEqual([{ matches: true }]);
      expect((await call(recoverPath, candidate, { code })).status).toBe(400);
      expect((await rotatedCall(recoverPath, candidate, { code })).status).toBe(200);
      const recovered = await owner(candidate);
      expect(recovered).toMatchObject({ ownerId: workspace.ownerId, guest: true });
      expect(recovered.expiresAt).toBeGreaterThan(Date.now());
      expect((await rotatedCall("/api/session", original)).status).toBe(401);
      expect((await rotatedCall(recoverPath, await guest(), { code })).status).toBe(400);
    } finally {
      await rotated.close();
    }
  });

  it("lets only one concurrent redemption claim a guest workspace and preserves its ledger", async () => {
    const original = await guest();
    const workspace = await owner(original);
    const occupied = await guest();
    const otherWorkspace = await owner(occupied);
    await withOwner(ledger, workspace.ownerId, (client) =>
      client.query(
        `INSERT INTO panam.transactions (
          owner_id, id, created_at_ms, updated_at_ms, device_id, amount_minor, occurred_at_ms,
          local_date, note, type, is_split, is_lending_repayment, is_card_payment_settlement
        ) VALUES ($1, 's2-entry', 1, 1, 'b1', 125, 1, '1970-01-01', '', 'expense', false, false, false)`,
        [workspace.ownerId],
      ),
    );
    const readLedger = (ownerId: string) =>
      withOwner(ledger, ownerId, (client) =>
        client.query("SELECT * FROM panam.transactions WHERE id = 's2-entry'"),
      );
    const before = await readLedger(workspace.ownerId);
    expect(before.rowCount).toBe(1);
    expect((await readLedger(otherWorkspace.ownerId)).rowCount).toBe(0);

    const issue = await call("/api/guest/recovery-code", original, {});
    expect(issue.status).toBe(200);
    const { code } = await issue.json();
    const recoverPath = "/api/guest/recover";
    expect((await call(recoverPath, occupied, { code })).status).toBe(409);
    const contenders = await Promise.all([guest(), guest()]);
    const attempts = await Promise.all(
      contenders.map((cookie) => call(recoverPath, cookie, { code })),
    );
    expect(attempts.map((response) => response.status).sort()).toEqual([200, 400]);
    const winner = attempts.findIndex((response) => response.ok);
    const recovered = await owner(contenders[winner]!);
    expect(recovered).toMatchObject({ ownerId: workspace.ownerId, guest: true });
    expect(recovered.expiresAt).toBeGreaterThan(Date.now());
    expect((await call("/api/session", original)).status).toBe(401);
    expect(await owner(occupied)).toEqual(otherWorkspace);
    expect((await readLedger(workspace.ownerId)).rows).toEqual(before.rows);
    expect((await readLedger(otherWorkspace.ownerId)).rowCount).toBe(0);
  });

  it("rate-limits valid-format redemption failures per guest independently of code issuance", async () => {
    const cookie = await guest();
    const recoverPath = "/api/guest/recover";
    const issuePath = "/api/guest/recovery-code";
    const code = randomBytes(32).toString("base64url");
    for (let attempt = 0; attempt < 5; attempt++) {
      expect((await call(recoverPath, cookie, { code })).status).toBe(400);
    }
    expect((await call(recoverPath, cookie, { code })).status).toBe(429);
    expect((await call(recoverPath, await guest(), { code })).status).toBe(400);
    for (let attempt = 0; attempt < 5; attempt++) {
      expect((await call(issuePath, cookie, {})).status).toBe(200);
    }
    expect((await call(issuePath, cookie, {})).status).toBe(429);
  });

  it("replaces a lost issuance and verifies a lost redemption without provisioning another owner", async () => {
    const original = await guest();
    const { ownerId } = await owner(original);
    const issue = () => call("/api/guest/recovery-code", original, {});
    const first = await issue();
    expect(first.headers.get("cache-control")).toContain("no-store");
    const { code: previous } = await first.json();
    expect((await issue()).status).toBe(200); // The client never receives this code.
    const { code } = await (await issue()).json();
    const candidate = await guest();
    const bound = "/api/session?existing=1";
    expect((await call(bound, candidate)).status).toBe(204);
    expect((await call("/api/guest/recover", candidate, { code: previous })).status).toBe(400);
    expect((await call(bound, candidate)).status).toBe(204);
    const lost = await call("/api/guest/recover", candidate, { code });
    expect(lost.status).toBe(200);
    expect(lost.headers.get("cache-control")).toContain("no-store");
    expect(await (await call(bound, candidate)).json()).toMatchObject({ ownerId, guest: true });
    expect((await call(bound, original)).status).toBe(401);
    expect((await call("/api/guest/recover", await guest(), { code })).status).toBe(400);
    const fresh = await call("/api/guest/recovery-code", candidate, {});
    const { code: next } = await fresh.json();
    const nextGuest = await guest();
    expect((await call("/api/guest/recover", nextGuest, { code: next })).status).toBe(200);
    expect(await owner(nextGuest)).toMatchObject({ ownerId, guest: true });
  });

  it("keeps a guest and their recovery code after cancellation, verification failure and expiry", async () => {
    const cookie = await guest();
    const original = await owner(cookie);
    const { code } = await (await call("/api/guest/recovery-code", cookie, {})).json();
    const subject = syntheticGoogleSubject();
    const callback = await simulateConsent(cookie, "link", subject);
    const canceled = callback.replace("code=mock-code", "error=access_denied");
    expect((await call(canceled, cookie)).headers.get("location")).toBe(
      `${origin}/login/?auth=canceled`,
    );
    expect((await call(callback, cookie)).headers.get("location")).toContain("auth=failed");
    expect(await owner(cookie)).toEqual(original);

    const failed = await simulateConsent(cookie, "link", subject);
    vi.spyOn(OAuth2Client.prototype, "verifyIdToken").mockRejectedValueOnce(
      new Error("Invalid ID token"),
    );
    expect((await call(failed, cookie)).headers.get("location")).toBe(
      `${origin}/login/?auth=failed`,
    );
    expect(await owner(cookie)).toEqual(original);

    const expired = await simulateConsent(cookie, "link", subject);
    await identityDb.query(
      `UPDATE public.session SET "expiresAt" = now() - interval '1 second'
       WHERE "userId" = (SELECT auth_user_id FROM panam.owner_identities WHERE owner_id = $1)`,
      [original.ownerId],
    );
    expect((await call(expired, cookie)).headers.get("location")).toBe(
      `${origin}/login/?auth=expired`,
    );
    expect((await call("/api/auth/sign-in/anonymous", cookie, {})).status).toBe(409);
    const candidate = await guest();
    expect((await call("/api/guest/recover", candidate, { code })).status).toBe(200);
    expect(await owner(candidate)).toMatchObject({ ownerId: original.ownerId, guest: true });
  });

  it("can cancel a claimed Google link before its verified callback commits", async () => {
    const cookie = await guest();
    const original = await owner(cookie);
    const subject = syntheticGoogleSubject();
    const callback = await simulateConsent(cookie, "link", subject);
    let claimed!: () => void;
    let finish!: () => void;
    const claiming = new Promise<void>((resolve) => (claimed = resolve));
    const waiting = new Promise<void>((resolve) => (finish = resolve));
    vi.spyOn(OAuth2Client.prototype, "getToken").mockImplementationOnce(async () => {
      claimed();
      await waiting;
      return { tokens: { id_token: "mock" }, res: null };
    });
    const callbackResponse = call(callback, cookie);
    await claiming;
    try {
      expect((await call(callback, cookie)).headers.get("location")).toContain("auth=failed");
      const cancel = await api.fetch(
        new Request(`${origin}/api/google/link/cancel`, {
          method: "POST",
          headers: { origin, cookie, "x-panam-workspace-owner": original.ownerId },
        }),
      );
      expect(cancel.status).toBe(204);
    } finally {
      finish();
    }
    expect((await callbackResponse).headers.get("location")).toBe(`${origin}/login/?auth=failed`);
    expect(await owner(cookie)).toEqual(original);
    expect(
      (await identityDb.query('SELECT id FROM public.account WHERE "accountId" = $1', [subject]))
        .rowCount,
    ).toBe(0);
  });

  it("links Google in place and preserves both ledgers on a provider collision", async () => {
    const cookie = await guest();
    const original = await owner(cookie);
    const issue = await call("/api/guest/recovery-code", cookie, {});
    expect(issue.status).toBe(200);
    const { code } = await issue.json();
    const subject = syntheticGoogleSubject();
    const callback = await simulateConsent(cookie, "link", subject);
    expect((await call(callback, await guest())).headers.get("location")).toContain("auth=failed");
    const result = await call(callback, cookie);
    expect(result.headers.get("location")).toContain("auth=linked");
    expect((await call("/api/session", cookie)).status).toBe(401);
    expect((await call("/api/guest/recover", await guest(), { code })).status).toBe(400);
    const binding = await identityDb.query(
      `SELECT i.owner_id, u."isAnonymous"
      FROM public.account a JOIN panam.owner_identities i ON i.auth_user_id = a."userId"
      JOIN public."user" u ON u.id = a."userId" WHERE a."accountId" = $1`,
      [subject],
    );
    expect(binding.rows).toEqual([{ owner_id: original.ownerId, isAnonymous: false }]);
    const linkedCookie = await loginGoogle(subject);
    const linked = await owner(linkedCookie);
    const { rows: sessions } = await identityDb.query<{ id: string; expiresAt: Date }>(
      `SELECT s.id, s."expiresAt"
       FROM public.session s JOIN public.account a ON a."userId" = s."userId"
       WHERE a."providerId" = 'google' AND a."accountId" = $1`,
      [subject],
    );
    expect(sessions).toHaveLength(1);
    const [persisted] = sessions;
    expect(linked).toEqual({
      ownerId: original.ownerId,
      guest: false,
      expiresAt: persisted!.expiresAt.getTime(),
      appLockRecoveryEligible: false,
    });
    expect(Number.isSafeInteger(linked.expiresAt)).toBe(true);
    expect(linked.expiresAt).toBeGreaterThan(Date.now());
    expect((await call("/api/guest/recovery-code", linkedCookie, {})).status).toBe(409);
    const stored = await identityDb.query(
      'SELECT "accessToken", "refreshToken", "idToken" FROM public.account WHERE "accountId" = $1',
      [subject],
    );
    expect(stored.rows).toEqual([{ accessToken: null, refreshToken: null, idToken: null }]);
    const other = await guest();
    const otherOwner = await owner(other);
    const collision = await simulateConsent(other, "link", subject);
    expect((await call(collision, other)).headers.get("location")).toContain("auth=conflict");
    expect(await owner(other)).toEqual(otherOwner);
    await identityDb.query(
      "UPDATE public.session SET \"expiresAt\" = now() - interval '1 second' WHERE id = $1",
      [persisted!.id],
    );
    expect((await call("/api/session", linkedCookie)).status).toBe(401);
    expect(await owner(other)).toEqual(otherOwner);
  });

  it("requires an eligible owner, recovery-specific Google exchange, session and browser binding", async () => {
    const subject = syntheticGoogleSubject();
    const cookie = await loginGoogle(subject);
    const { ownerId } = await owner(cookie);
    const otherCookie = await loginGoogle(syntheticGoogleSubject());
    const other = await owner(otherCookie);
    const binding = randomBytes(32).toString("hex");
    expect((await recovery("start", cookie, other.ownerId, binding)).status).toBe(403);
    expect((await recovery("consume", cookie, ownerId, binding)).status).toBe(409);

    const wrong = await recoveryStart(cookie, ownerId);
    const wrongSubject = mockGoogleExchange(wrong.authorization, syntheticGoogleSubject());
    expect((await call(wrongSubject, cookie)).headers.get("location")).toContain(
      "app-lock-recovery=failed",
    );
    expect((await recovery("consume", cookie, ownerId, wrong.binding)).status).toBe(409);

    const badNonce = await recoveryStart(cookie, ownerId);
    const nonceCallback = mockGoogleExchange(
      badNonce.authorization,
      subject,
      undefined,
      "wrong-nonce",
    );
    expect((await call(nonceCallback, cookie)).headers.get("location")).toContain(
      "app-lock-recovery=failed",
    );

    const attempt = await recoveryStart(cookie, ownerId);
    const callback = mockGoogleExchange(attempt.authorization, subject);
    expect((await recovery("consume", cookie, ownerId, attempt.binding)).status).toBe(409);
    expect((await call(callback, otherCookie)).headers.get("location")).toContain("auth=failed");
    expect((await call(callback, cookie)).headers.get("location")).toContain(
      "app-lock-recovery=verified",
    );
    const exchange = vi
      .mocked(OAuth2Client.prototype.getToken)
      .mock.calls.at(-1)?.[0] as GetTokenOptions;
    expect(createHash("sha256").update(exchange.codeVerifier!).digest("base64url")).toBe(
      attempt.authorization.searchParams.get("code_challenge"),
    );
    expect(vi.mocked(OAuth2Client.prototype.verifyIdToken)).toHaveBeenLastCalledWith({
      idToken: "mock",
      audience: "b1-synthetic",
    });
    expect((await call(callback, cookie)).headers.get("location")).toContain("auth=failed");
    const sameOwnerDifferentSession = await loginGoogle(subject);
    expect(
      (await recovery("consume", sameOwnerDifferentSession, ownerId, attempt.binding)).status,
    ).toBe(409);
    expect((await recovery("consume", cookie, ownerId, binding)).status).toBe(409);
    const concurrent = await Promise.all([
      recovery("consume", cookie, ownerId, attempt.binding),
      recovery("consume", cookie, ownerId, attempt.binding),
    ]);
    expect(concurrent.map((response) => response.status).sort()).toEqual([204, 409]);
  });

  it("excludes guests, linked guests after Google sign-in, and identities without independent provenance", async () => {
    const cookie = await guest();
    const { ownerId } = await owner(cookie);
    expect(await owner(cookie)).toMatchObject({ guest: true, appLockRecoveryEligible: false });
    const binding = randomBytes(32).toString("hex");
    expect((await recovery("start", cookie, ownerId, binding)).status).toBe(403);
    const subject = syntheticGoogleSubject();
    const callback = await simulateConsent(cookie, "link", subject);
    expect((await call(callback, cookie)).headers.get("location")).toContain("auth=linked");
    const linked = await loginGoogle(subject);
    // Even a Google account with an OIDC scope cannot override guest-link provenance.
    await identityDb.query("UPDATE public.account SET scope = 'openid' WHERE \"accountId\" = $1", [
      subject,
    ]);
    expect(await owner(linked)).toMatchObject({
      ownerId,
      guest: false,
      appLockRecoveryEligible: false,
    });
    expect((await recovery("start", linked, ownerId, binding)).status).toBe(403);
    expect((await recovery("consume", linked, ownerId, binding)).status).toBe(403);

    const legacySubject = syntheticGoogleSubject();
    const legacy = await loginGoogle(legacySubject);
    const legacyOwner = await owner(legacy);
    expect(legacyOwner).toMatchObject({ appLockRecoveryEligible: true });
    await identityDb.query('UPDATE public.account SET scope = NULL WHERE "accountId" = $1', [
      legacySubject,
    ]);
    expect(await owner(legacy)).toMatchObject({ appLockRecoveryEligible: false });
    expect((await recovery("start", legacy, legacyOwner.ownerId, binding)).status).toBe(403);
  });

  it("invalidates abandoned, replaced, expired and signed-out recovery authorization", async () => {
    const subject = syntheticGoogleSubject();
    const cookie = await loginGoogle(subject);
    const { ownerId } = await owner(cookie);
    const [first, second] = await Promise.all([
      recoveryStart(cookie, ownerId),
      recoveryStart(cookie, ownerId),
    ]);
    const results = [];
    for (const attempt of [first, second]) {
      const callback = mockGoogleExchange(attempt.authorization, subject);
      results.push((await call(callback, cookie)).headers.get("location"));
    }
    expect(
      results.filter((location) => location?.includes("app-lock-recovery=verified")),
    ).toHaveLength(1);

    async function expire(verified: boolean) {
      await identityDb.query(
        `UPDATE panam.google_oauth_states SET expires_at = clock_timestamp() - interval '1 second'
         WHERE purpose = 'recovery' AND recovery_owner_id = $1 AND recovery_verified = $2`,
        [ownerId, verified],
      );
    }
    const pending = await recoveryStart(cookie, ownerId);
    await expire(false);
    expect(
      (await call(mockGoogleExchange(pending.authorization, subject), cookie)).headers.get(
        "location",
      ),
    ).toContain("auth=failed");
    const verified = await recoveryStart(cookie, ownerId);
    const callback = mockGoogleExchange(verified.authorization, subject);
    expect((await call(callback, cookie)).headers.get("location")).toContain(
      "app-lock-recovery=verified",
    );
    await expire(true);
    expect((await recovery("consume", cookie, ownerId, verified.binding)).status).toBe(409);

    const logout = await recoveryStart(cookie, ownerId);
    expect(
      (await call(mockGoogleExchange(logout.authorization, subject), cookie)).headers.get(
        "location",
      ),
    ).toContain("app-lock-recovery=verified");
    expect((await call("/api/auth/sign-out", cookie, {})).status).toBe(204);
    expect((await recovery("consume", cookie, ownerId, logout.binding)).status).toBe(401);
    const newCookie = await loginGoogle(subject);
    expect((await recovery("consume", newCookie, ownerId, logout.binding)).status).toBe(409);
    expect(
      (
        await identityDb.query(
          "SELECT digest FROM panam.google_oauth_states WHERE recovery_owner_id = $1",
          [ownerId],
        )
      ).rows,
    ).toHaveLength(0);
  });

  it("accepts only same-account Gmail and keeps refresh tokens server-side", async () => {
    const cookie = await guest();
    const subject = syntheticGoogleSubject();
    const { ownerId } = await owner(cookie);
    // Simulate an already authenticated Google user without Google's network.
    await identityDb.query(
      `UPDATE public."user" SET "isAnonymous" = false
      WHERE id = (SELECT auth_user_id FROM panam.owner_identities WHERE owner_id = $1)`,
      [ownerId],
    );
    await identityDb.query(
      `INSERT INTO public.account (id, "accountId", "providerId", "userId")
      SELECT $2, $3, 'google', auth_user_id FROM panam.owner_identities WHERE owner_id = $1`,
      [ownerId, randomUUID(), subject],
    );
    const scope = "https://www.googleapis.com/auth/gmail.readonly";
    const mismatch = await simulateConsent(cookie, "gmail", syntheticGoogleSubject(), scope);
    expect((await call(mismatch, cookie)).headers.get("location")).toContain("auth=consent");
    const callback = await simulateConsent(cookie, "gmail", subject, scope);
    expect((await call(callback, cookie)).headers.get("location")).toContain(
      "auth=gmail-connected",
    );
    expect((await call(callback, cookie)).headers.get("location")).toContain("auth=failed");
    const refresh = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(Response.json({ access_token: "synthetic-access" }));
    expect(await (await call("/api/google/gmail/check", cookie, {})).json()).toEqual({
      connected: true,
    });
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("enforces object ownership, discards transaction context, and rolls back ledger writes", async () => {
    const first = await guest();
    const second = await guest();
    const { ownerId } = await owner(first);
    const otherId = (await owner(second)).ownerId;
    const objectId = randomUUID();
    await withOwner(ledger, ownerId, (client) =>
      client.query(
        `INSERT INTO panam.objects
      (owner_id, id, object_key, sha256, byte_length, mime_type, purpose, status)
      VALUES ($1, $2, $3, $4, 10, 'image/png', 'artwork', 'ready')`,
        [ownerId, objectId, `${ownerId}/synthetic.png`, Buffer.alloc(32)],
      ),
    );
    expect((await call(`/api/objects/${objectId}`, second)).status).toBe(404);
    const signed = await call(`/api/objects/${objectId}`, first);
    expect(signed.status).toBe(200);
    expect(new URL((await signed.json()).url).searchParams.get("X-Amz-Expires")).toBe("60");
    const connection = await app.connect();
    try {
      await connection.query("BEGIN");
      await connection.query("SELECT set_config('panam.owner_id', $1, true)", [ownerId]);
      expect((await connection.query("SELECT id FROM panam.objects")).rowCount).toBe(1);
      await connection.query("ROLLBACK");
      expect((await connection.query("SELECT id FROM panam.objects")).rowCount).toBe(0);
    } finally {
      connection.release();
    }
    await expect(
      withOwner(ledger, ownerId, (client) =>
        client.query(
          "INSERT INTO panam.people (owner_id, id, created_at_ms, updated_at_ms, device_id, name) VALUES ($1, 'test-person', 1, 1, 'b1', 'Synthetic')",
          [otherId],
        ),
      ),
    ).rejects.toMatchObject({ code: "42501" });

    await expect(
      withOwner(ledger, ownerId, async (client) => {
        await client.query(
          "INSERT INTO panam.people (owner_id, id, created_at_ms, updated_at_ms, device_id, name) VALUES ($1, 'test-person', 1, 1, 'b1', 'Synthetic')",
          [ownerId],
        );
        await client.query(
          `INSERT INTO panam.transactions (
        owner_id, id, created_at_ms, updated_at_ms, device_id, amount_minor, occurred_at_ms,
        local_date, note, type, account_id, is_split, is_lending_repayment, is_card_payment_settlement
      ) VALUES ($1, 'invalid-fk', 1, 1, 'b1', 1, 1, '1970-01-01', '', 'expense', 'missing', false, false, false)`,
          [ownerId],
        );
      }),
    ).rejects.toMatchObject({ code: "23503" });
    await transaction(ledger, async (client) => {
      await client.query("SELECT set_config('panam.owner_id', $1, true)", [ownerId]);
      expect((await client.query("SELECT id FROM panam.people")).rowCount).toBe(0);
    });
  });
});
