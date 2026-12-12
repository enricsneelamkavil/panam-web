import { randomUUID } from "node:crypto";
import {
  LoginTicket,
  OAuth2Client,
  type Credentials,
  type GetTokenOptions,
  type VerifyIdTokenOptions,
} from "google-auth-library";
import { expect, it, vi } from "vitest";

import { importsOverview, runSources } from "../src/lib/financial-imports";
import { pool, withOwner } from "./db";
import { backendEnvironment } from "./env";
import { createApi } from "./index";
import { financialImports } from "./financial-imports";

const origin = "https://panam-b3.invalid";
const endpoint = "/api/financial-imports";
const scope = "https://www.googleapis.com/auth/gmail.readonly";
const syntheticText = Buffer.from("Synthetic statement entry");
const syntheticPdf = Buffer.from("%PDF-1.7\nSynthetic fixture\n%%EOF");
const matchedTime = Date.parse("2026-05-02T08:00:00Z");
const newTime = Date.parse("2026-05-03T08:00:00Z");
type Device = { owner: string; cookie: string };

it.skipIf(!process.env.PANAM_B1_TEST_DATABASE)(
  "keeps one server Gmail run per owner and deduplicates staged Gmail IDs on loopback PostgreSQL",
  async () => {
    const url = new URL(process.env.PANAM_B1_TEST_DATABASE!);
    if (url.hostname !== "127.0.0.1" || !url.pathname.startsWith("/panam_b1_"))
      throw new Error("Requires disposable loopback PostgreSQL.");
    const operator = pool(url.toString());
    url.username = "panam_b1_app";
    const app = pool(url.toString());
    const owner = randomUUID();
    const other = randomUUID();
    try {
      await operator.query("INSERT INTO panam.owners(id) VALUES ($1),($2)", [owner, other]);
      await operator.query(
        "INSERT INTO panam.email_import_rules(owner_id,sender,subject_contains,kind,enabled) VALUES($1,'sender@example.invalid','Fixture','transaction',true)",
        [owner],
      );
      const imports = financialImports(app);
      const start = () =>
        imports.start(
          owner,
          "synthetic-subject",
          new Request("http://localhost/api/financial-imports/start", {
            method: "POST",
            body: JSON.stringify({ range: { from: "2026-01-15", to: "2026-01-15" } }),
          }),
        );
      await withOwner(app, owner, async (client) => {
        await client.query("SELECT pg_advisory_xact_lock(3873491, hashtext($1))", [owner]);
        await expect(start()).resolves.toEqual({ status: "busy" });
      });
      const result = await start();
      expect(result).toMatchObject({ status: "active", id: expect.any(String) });
      await expect(start()).resolves.toEqual(result);
      await expect(
        operator.query(
          "INSERT INTO panam.email_import_runs(owner_id,google_subject) VALUES($1,'fixture')",
          [owner],
        ),
      ).rejects.toMatchObject({ code: "23505" });
      const insert = (owner: string) =>
        operator.query(
          "INSERT INTO panam.email_import_messages(owner_id,gmail_id,sender,subject,received_at) VALUES($1,'synthetic-message','sender@example.invalid','Fixture',now())",
          [owner],
        );
      await insert(owner);
      await expect(insert(owner)).rejects.toMatchObject({ code: "23505" });
      await expect(insert(other)).resolves.toMatchObject({ rowCount: 1 });
    } finally {
      await Promise.all([operator.end(), app.end()]);
    }
  },
);

it.skipIf(!process.env.PANAM_B1_TEST_DATABASE)(
  "retrieves a message shared by two same-sender rules once and retains both rule associations",
  async () => {
    const url = new URL(process.env.PANAM_B1_TEST_DATABASE!);
    if (url.hostname !== "127.0.0.1" || !url.pathname.startsWith("/panam_b1_"))
      throw new Error("Requires disposable loopback PostgreSQL.");
    const operator = pool(url.toString());
    url.username = "panam_b1_app";
    const app = pool(url.toString());
    const owner = randomUUID();
    const contentReads: string[] = [];
    const syntheticText = Buffer.from("Synthetic statement entry");
    const syntheticPdf = Buffer.from("%PDF-1.7\nSynthetic fixture\n%%EOF");
    const matchedTime = Date.parse("2026-05-02T08:00:00Z");
    try {
      await operator.query("INSERT INTO panam.owners(id) VALUES ($1)", [owner]);
      await operator.query(
        "INSERT INTO panam.email_import_rules(owner_id,sender,subject_contains,kind,target_id,enabled) VALUES($1,'alerts@example.invalid','','statement',NULL,true)",
        [owner],
      );
      await operator.query(
        "INSERT INTO panam.email_import_rules(owner_id,sender,subject_contains,kind,target_id,enabled) VALUES($1,'alerts@example.invalid','','transaction',NULL,true)",
        [owner],
      );
      const imports = financialImports(app);
      const { id: runId } = await imports.start(
        owner,
        "dedup-subject",
        new Request("http://localhost/api/financial-imports/start", {
          method: "POST",
          body: JSON.stringify({ range: { from: "2026-05-01", to: "2026-05-02" } }),
        }),
      );
      expect(runId).toBeDefined();
      const step = () =>
        imports.step(
          owner,
          "dedup-subject",
          async () => "synthetic-token",
          new Request("http://localhost/api/financial-imports/step", {
            method: "POST",
            body: JSON.stringify({ id: runId }),
          }),
        );

      vi.spyOn(globalThis, "fetch").mockImplementation(async (request) => {
        const url = new URL(request instanceof Request ? request.url : request);
        if (url.origin === "https://oauth2.googleapis.com" && url.pathname === "/token") {
          return Response.json({ access_token: "synthetic-read-access" });
        }
        if (url.origin !== "https://gmail.googleapis.com") {
          return Response.json({}, { status: 404 });
        }
        const parts = url.pathname.split("/messages")[1]!.split("/");
        const id = parts[1];
        const partId = parts[3];
        if (!id) {
          return Response.json({ messages: [{ id: "matched-1" }] });
        }
        if (partId) {
          return Response.json({ size: syntheticPdf.length, data: syntheticPdf.toString("base64url") });
        }
        if (url.searchParams.get("format") === "metadata") {
          return Response.json({
            id,
            internalDate: String(matchedTime),
            sizeEstimate: 1000,
            payload: { headers: [
              { name: "From", value: "Bank <alerts@example.invalid>" },
              { name: "Subject", value: "May STATEMENT" },
            ] },
          });
        }
        contentReads.push(id);
        return Response.json({
          payload: {
            mimeType: "multipart/mixed",
            parts: [
              { partId: "0", mimeType: "text/plain", body: { size: syntheticText.length, data: syntheticText.toString("base64url") } },
              { partId: "1", mimeType: "application/pdf", filename: "fixture.pdf", body: { size: syntheticPdf.length, attachmentId: "pdf-attachment" } },
            ],
          },
        });
      });
      try {
        // Rule A lists the page (no content read yet).
        expect(await step()).toEqual({ status: "pending" });
        // Rule A processes the shared message: reads content once.
        expect(await step()).toEqual({ status: "pending" });
        // Rule B lists the page again (no content read).
        expect(await step()).toEqual({ status: "pending" });
        // Rule B processes the same message: content must NOT be re-read,
        // but its own rule association is still recorded and the run completes.
        expect(await step()).toEqual({ status: "complete" });
        expect(contentReads).toEqual(["matched-1"]);
        expect(contentReads).toEqual(["matched-1"]);

        await withOwner(app, owner, async (client) => {
          const messages = await client.query<{ n: number }>(
            "SELECT count(*)::integer AS n FROM panam.email_import_messages WHERE gmail_id = $1",
            ["matched-1"],
          );
          expect(messages.rows[0]!.n).toBe(1);
          const distinctRules = await client.query<{ n: number }>(
            "SELECT count(DISTINCT rule_id)::integer AS n FROM panam.email_import_matches WHERE message_id IN (SELECT id FROM panam.email_import_messages WHERE gmail_id = $1)",
            ["matched-1"],
          );
          expect(distinctRules.rows[0]!.n).toBe(2);
        });
      } finally {
        vi.restoreAllMocks();
      }
    } finally {
      await Promise.all([operator.end(), app.end()]);
    }
  },
);

it.skipIf(process.env.PANAM_B3_TEST !== "true")(
  "runs Financial Imports over authenticated requests and real isolated Neon with synthetic Gmail",
  async () => {
    const env = backendEnvironment({
      ...process.env,
      APP_ORIGIN: origin,
      BETTER_AUTH_URL: origin,
      GOOGLE_CLIENT_ID: "b3-synthetic",
      GOOGLE_CLIENT_SECRET: "b3-synthetic",
    });
    for (const value of [env.PANAM_DATABASE_URL, env.AUTH_DATABASE_URL, env.VAULT_DATABASE_URL]) {
      const url = new URL(value);
      if (
        process.env.NEON_BRANCH_ID !== "br-icy-star-biwr5ffz" ||
        url.hostname !== "ep-aged-base-bi0o99fr-pooler.c-5.ap-southeast-1.aws.neon.tech" ||
        url.pathname !== "/panam_b1_dev"
      )
        throw new Error("Use the existing synthetic-only Neon workspace settings.");
    }
    const api = createApi(env);
    const otherApi = createApi(env);
    const auth = pool(env.AUTH_DATABASE_URL);
    const app = pool(env.PANAM_DATABASE_URL);
    function call(path: string, device?: Device, body?: object, handler = api) {
      return handler.fetch(
        new Request(origin + path, {
          method: body ? "POST" : "GET",
          headers: {
            ...(device && { cookie: device.cookie, "x-panam-workspace-owner": device.owner }),
            ...(body && { origin, "content-type": "application/json" }),
          },
          ...(body && { body: JSON.stringify(body) }),
        }),
      );
    }
    async function guest(): Promise<Device> {
      const response = await call("/api/auth/sign-in/anonymous", undefined, {});
      expect(response.status).toBe(204);
      const cookie = response.headers
        .getSetCookie()
        .find((v) => v.includes("session_token="))!
        .split(";")[0]!;
      const session = await call("/api/session", { owner: "", cookie });
      return { owner: (await session.json()).ownerId, cookie };
    }
    async function google(device: Device, subject: string) {
      await auth.query(
        `UPDATE public."user" SET "isAnonymous" = false, email = $2
         WHERE id = (SELECT auth_user_id FROM panam.owner_identities WHERE owner_id = $1)`,
        [device.owner, `${subject}@example.invalid`],
      );
      await auth.query(
        `INSERT INTO public.account (id,"accountId","providerId","userId")
         SELECT $2,$3,'google',auth_user_id FROM panam.owner_identities WHERE owner_id = $1`,
        [device.owner, randomUUID(), subject],
      );
    }
    async function consent(device: Device, subject: string, grantedScope = scope) {
      const response = await call(endpoint + "/connect", device, {});
      expect(response.status).toBe(200);
      const url = new URL((await response.json()).url);
      expect(url.searchParams.get("scope")?.split(" ")).toEqual([
        "openid",
        "email",
        "profile",
        scope,
      ]);
      const oauth: {
        getToken(options: GetTokenOptions): Promise<{ tokens: Credentials }>;
        verifyIdToken(options: VerifyIdTokenOptions): Promise<LoginTicket>;
      } = OAuth2Client.prototype;
      vi.spyOn(oauth, "getToken").mockResolvedValue({
        tokens: { id_token: "synthetic", scope: grantedScope, refresh_token: "synthetic-refresh" },
      });
      vi.spyOn(oauth, "verifyIdToken").mockResolvedValue(
        new LoginTicket("synthetic", {
          sub: subject,
          nonce: url.searchParams.get("nonce")!,
          aud: env.GOOGLE_CLIENT_ID,
          iss: "https://accounts.google.com",
          iat: 1,
          exp: 2,
          email_verified: true,
          email: `${subject}@example.invalid`,
        }),
      );
      const callback = await call(
        `/api/integrations/google/callback?state=${url.searchParams.get("state")}&code=fixture`,
        device,
      );
      return callback.headers.get("location");
    }
    const overview = async (device: Device, handler = api) => {
      const response = await call(endpoint, device, undefined, handler);
      expect(response.status).toBe(200);
      return importsOverview.parse(await response.json());
    };
    const action = async (device: Device, path: string, body: object, handler = api) => {
      const response = await call(endpoint + path, device, body, handler);
      const result = await response.json();
      expect(response.status, JSON.stringify(result)).toBe(200);
      return result;
    };
    async function finish(device: Device, id: string) {
      for (let index = 0; index < 30; index++) {
        const { status } = await action(device, "/step", { id }, otherApi);
        if (status !== "pending") return status;
      }
      throw new Error("The fetch did not finish within its fixture steps.");
    }
    const checkpoint = (owner: string) =>
      withOwner(app, owner, async (db) => {
        return (
          await db.query(
            `SELECT (SELECT jsonb_agg(to_jsonb(a)) FROM panam.accounts a) AS accounts,
                (SELECT count(*) FROM panam.transactions) AS transactions,
                (SELECT count(*) FROM panam.investments) AS investments,
                (SELECT count(*) FROM panam.sync_changes) AS changes,
                (SELECT count(*) FROM panam.import_candidates) AS candidates`,
          )
        ).rows[0];
      });

    let expire = false;
    let throttle = false;
    let failAttachment = false;
    let stalePage = false;
    let incremental = false;
    const listQueries: string[] = [];
    const contentReads: string[] = [];
    let holdList: Promise<void> | undefined;
    let acknowledgeList: (() => void) | undefined;
    let releaseList: (() => void) | undefined;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (request, options) => {
      const url = new URL(request instanceof Request ? request.url : request);
      if (url.origin === "https://oauth2.googleapis.com" && url.pathname === "/token") {
        expect(String(options?.body)).toContain("refresh_token=synthetic-refresh");
        return expire
          ? Response.json({ error: "invalid_grant" }, { status: 400 })
          : Response.json({ access_token: "synthetic-read-access" });
      }
      expect(url.origin).toBe("https://gmail.googleapis.com");
      expect(new Headers(options?.headers).get("Authorization")).toBe(
        "Bearer synthetic-read-access",
      );
      const [, id, , partId] = url.pathname.split("/messages")[1]!.split("/");
      if (!id) {
        const query = url.searchParams.get("q")!;
        listQueries.push(query);
        if (holdList) {
          acknowledgeList?.();
          await holdList;
        }
        if (throttle) return Response.json({}, { status: 429, headers: { "Retry-After": "60" } });
        if (url.searchParams.has("pageToken")) {
          if (stalePage) {
            stalePage = false;
            return Response.json({}, { status: 400 });
          }
          return Response.json({ messages: [{ id: "outside" }, { id: "matched" }] });
        }
        if (query.includes("broker@example.invalid")) return Response.json({});
        return incremental
          ? Response.json({ messages: [{ id: "matched" }, { id: "new" }] })
          : Response.json({
              messages: [{ id: "wrong-sender" }, { id: "wrong-subject" }, { id: "matched" }],
              nextPageToken: "next-page",
            });
      }
      if (partId) {
        expect(partId).toBe("pdf-attachment");
        if (failAttachment) return Response.json({}, { status: 503 });
        return Response.json({
          size: syntheticPdf.length,
          data: syntheticPdf.toString("base64url"),
        });
      }
      if (url.searchParams.get("format") === "metadata")
        return Response.json({
          id,
          internalDate: String(id === "new" || id === "outside" ? newTime : matchedTime),
          sizeEstimate: 1000,
          payload: {
            headers: [
              {
                name: "From",
                value:
                  id === "wrong-sender"
                    ? "Bank <other@example.invalid>"
                    : "Bank <ALERTS@example.invalid>",
              },
              { name: "Subject", value: id === "wrong-subject" ? "Promotion" : "May STATEMENT" },
            ],
          },
        });
      contentReads.push(id);
      return Response.json({
        payload: {
          mimeType: "multipart/mixed",
          parts: [
            {
              partId: "0",
              mimeType: "text/plain",
              body: { size: syntheticText.length, data: syntheticText.toString("base64url") },
            },
            {
              partId: "1",
              mimeType: "application/pdf",
              filename: "fixture.pdf",
              body: { size: syntheticPdf.length, attachmentId: "pdf-attachment" },
            },
            {
              partId: "2",
              mimeType: "application/zip",
              filename: "ignored.zip",
              body: { size: 100, attachmentId: "ignored" },
            },
          ],
        },
      });
    });
    try {
      const a = await guest();
      expect((await call(endpoint, a)).status).toBe(403);
      const secondGuest = await guest();
      const other = await guest();
      const subject = `b3-${randomUUID()}`;
      await google(a, subject);
      await google(other, `b3-${randomUUID()}`);
      await auth.query(
        `UPDATE public.session SET "userId" = (SELECT auth_user_id FROM panam.owner_identities WHERE owner_id = $1)
         WHERE "userId" = (SELECT auth_user_id FROM panam.owner_identities WHERE owner_id = $2)`,
        [a.owner, secondGuest.owner],
      );
      const b = { ...secondGuest, owner: a.owner };
      expect(await consent(a, `other-${randomUUID()}`)).toContain("/email/?auth=consent");
      expect(await consent(a, subject, "openid")).toContain("/email/?auth=consent");
      expect((await overview(a)).connection).toBe("disconnected");
      expect(await consent(a, subject)).toContain("/email/?auth=gmail-connected");
      expect((await overview(b, otherApi)).connection).toBe("connected");
      expect((await call(endpoint, { ...other, owner: a.owner })).status).toBe(409);
      expect((await call(endpoint)).status).toBe(401);

      const accountId = "synthetic-b3-account";
      await withOwner(app, a.owner, (db) =>
        db.query(
          `INSERT INTO panam.accounts (owner_id,id,created_at_ms,updated_at_ms,device_id,name,type,balance_minor)
         VALUES ($1,$2,0,0,'synthetic','Fixture Bank','bank',43210)`,
          [a.owner, accountId],
        ),
      );
      const before = await checkpoint(a.owner);
      const bankRule = {
        sender: "Alerts@example.invalid",
        subjectContains: "statement",
        kind: "statement",
        targetId: accountId,
        enabled: true,
      };
      expect(
        (await call(endpoint + "/rule", other, { operation: "create", rule: bankRule })).status,
      ).toBe(400);
      await action(a, "/rule", { operation: "create", rule: bankRule });
      await action(a, "/rule", { operation: "create", rule: { ...bankRule, kind: "transaction" } });
      await action(a, "/rule", {
        operation: "create",
        rule: {
          ...bankRule,
          kind: "demat",
          sender: "broker@example.invalid",
          targetId: null,
          enabled: false,
        },
      });
      const shared = await overview(b, otherApi);
      expect(shared.rules).toHaveLength(3);
      expect(shared.targets).toContainEqual({
        id: accountId,
        name: "Fixture Bank",
        group: "account",
      });
      const demat = shared.rules.find((rule) => rule.kind === "demat")!;
      await action(b, "/rule", {
        operation: "edit",
        id: demat.id,
        version: demat.version,
        rule: { ...demat, enabled: true, subjectContains: "holding" },
      });
      expect(
        (
          await call(endpoint + "/rule", a, {
            operation: "delete",
            id: demat.id,
            version: demat.version,
          })
        ).status,
      ).toBe(409);
      expect((await overview(other)).rules).toEqual([]);
      expect((await call(endpoint + "/start", a, {})).status).toBe(400);

      const range = { from: "2026-05-01", to: "2026-05-02" };
      const { id } = await action(a, "/start", { range });
      expect(await action(b, "/start", { range }, otherApi)).toEqual({ id, status: "active" });
      expect((await call(endpoint + "/step", other, { id })).status).toBe(404);
      const listStarted = new Promise<void>((resolve) => {
        acknowledgeList = resolve;
      });
      holdList = new Promise<void>((resolve) => {
        releaseList = resolve;
      });
      throttle = true;
      const inFlight = action(a, "/step", { id });
      await listStarted;
      try {
        expect(await action(b, "/step", { id }, otherApi)).toEqual({ status: "busy" });
      } finally {
        releaseList?.();
        holdList = undefined;
      }
      expect(await inFlight).toEqual({ status: "rate_limited" });
      const rate = (await overview(a)).active!;
      expect(rate.retryAt).toBeTruthy();
      expect(await action(b, "/step", { id })).toEqual({ status: "rate_limited" });
      await withOwner(app, a.owner, (db) =>
        db.query(
          "UPDATE panam.email_import_runs SET retry_at = now() - interval '1 second' WHERE id = $1",
          [id],
        ),
      );
      throttle = false;
      expire = true;
      expect(await action(a, "/step", { id })).toEqual({ status: "reauthorize" });
      expect((await overview(b)).connection).toBe("reauthorization_required");
      expect(await consent(b, subject)).toContain("gmail-connected");
      expire = false;
      failAttachment = true;
      expect(await finish(b, id)).toBe("retry");
      expect((await overview(a)).active?.staged).toBe(0);
      failAttachment = false;
      stalePage = true;
      expect(await finish(a, id)).toBe("retry");
      expect((await overview(b)).active?.staged).toBe(1);
      expect(await finish(b, id)).toBe("complete");
      expect(contentReads).toEqual(["matched", "matched"]);
      const done = (await overview(a)).history[0]!;
      expect(done).toMatchObject({
        id,
        status: "complete",
        totalRules: 3,
        finishedRules: 3,
        matched: 1,
        staged: 1,
        omitted: 1,
      });
      expect(done.finishedAt).toBeTruthy();
      const results = runSources.parse(await (await call(`${endpoint}/sources/${id}`, b)).json());
      expect(results.sources).toHaveLength(1);
      const staged = results.sources[0]!;
      expect(staged.associations.map(({ kind, targetId }) => ({ kind, targetId }))).toEqual(
        expect.arrayContaining([
          { kind: "transaction", targetId: accountId },
          { kind: "statement", targetId: accountId },
        ]),
      );
      const file = `${endpoint}/attachment/${staged.attachments[0]!.id}`;
      const download = await call(file, b);
      expect(download.headers.get("cache-control")).toBe("private, no-store");
      expect(download.headers.get("content-disposition")).toBe(
        'attachment; filename="fixture.pdf"',
      );
      expect(Buffer.from(await download.arrayBuffer())).toEqual(syntheticPdf);
      expect((await call(file, other)).status).toBe(404);
      expect((await call(file)).status).toBe(401);
      expect((await call(`${endpoint}/body/${staged.id}`, other)).status).toBe(404);
      expect(await (await call(`${endpoint}/body/${staged.id}`, a)).json()).toEqual({
        body: syntheticText.toString(),
      });
      expect(await (await call(`${endpoint}/sources/${id}`, other)).json()).toEqual({
        sources: [],
        more: false,
      });

      incremental = true;
      listQueries.length = 0;
      const next = await action(b, "/start", {});
      expect(await finish(a, next.id)).toBe("complete");
      expect(
        listQueries.every((q) =>
          q.includes(`after:${Date.parse("2026-05-02T00:00:00+05:30") / 1000 - 1}`),
        ),
      ).toBe(true);
      expect(contentReads).toEqual(["matched", "matched", "new"]);
      const final = await overview(b);
      expect(final.history.map(({ matched, staged }) => ({ matched, staged }))).toEqual([
        { matched: 2, staged: 1 },
        { matched: 1, staged: 1 },
      ]);
      const savedDemat = final.rules.find((rule) => rule.kind === "demat")!;
      await action(b, "/rule", {
        operation: "edit",
        id: savedDemat.id,
        version: savedDemat.version,
        rule: { ...savedDemat, enabled: false },
      });
      const disabled = (await overview(a)).rules.find((rule) => rule.id === demat.id)!;
      expect(disabled.enabled).toBe(false);
      await action(a, "/rule", { operation: "delete", id: disabled.id, version: disabled.version });
      expect((await overview(b)).rules).toHaveLength(2);
      expect(await checkpoint(a.owner)).toEqual(before);
      expect(
        await withOwner(
          app,
          other.owner,
          async (db) => (await db.query("SELECT id FROM panam.email_import_messages")).rowCount,
        ),
      ).toBe(0);
    } finally {
      releaseList?.();
      vi.restoreAllMocks();
      await Promise.all([api.close(), otherApi.close(), auth.end(), app.end()]);
    }
  },
  180_000,
);
