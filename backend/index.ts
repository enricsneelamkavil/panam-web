import { stagedMigration } from "./staged-migration";
import { syncService } from "./sync";
import { readWorkspaceInput, workspaceService } from "./workspace";
import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { getSessionCookie } from "better-auth/cookies";
import { z } from "zod";

import {
  currentOwner,
  HttpError,
  newRecoveryCode,
  rateLimit,
  recoverGuest,
  setupAuth,
} from "./auth";
import { pool, withOwner } from "./db";
import { backendEnvironment, type BackendEnvironment } from "./env";
import {
  canRecoverAppLock,
  cancelGoogleLink,
  checkGmail,
  consumeGoogleRecovery,
  finishGoogle,
  gmailConnection,
  linkedSubject,
  refreshGmailToken,
  startGoogle,
} from "./google";
import { verificationScope } from "./gmail-verification";
import { financialClassification } from "./financial-classification";
import { financialImports } from "./financial-imports";
import { transactionEmailReview } from "./transaction-email-review";
import { statementImports } from "./statement-imports";
import { investmentImports } from "./investment-imports";
import { retentionService, retentionBulkSchema } from "./import-retention";
import { reconciliationService } from "./reconciliation";
import { objectStorageLifecycle } from "./object-storage-lifecycle";

const apiHeaders = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};
const recoverySchema = z.object({ code: z.string().regex(/^[A-Za-z0-9_-]{43}$/) });

/**
 * S1.2 reversible backend containment. When `PANAM_BACKEND_CONTAINMENT=true`,
 * reject ALL application requests with a generic 503 BEFORE authentication,
 * database access, OAuth callbacks, workspace sync, Gmail, vault, or maintenance.
 * No public bypass / client override; no sensitive detail in the response.
 * Optional `/api/health` (no sensitive processing / no DB) is the only exception.
 * Invalid containment configuration fails closed (treated as containment ON).
 */
function containmentEnabled(env: BackendEnvironment): boolean {
  return env.PANAM_BACKEND_CONTAINMENT === true;
}
function containmentResponse(): Response {
  return json({ error: "Service temporarily unavailable." }, 503);
}

function json(value: unknown, status = 200) {
  return Response.json(value, { status, headers: apiHeaders });
}

function redirect(env: BackendEnvironment, path: string) {
  return new Response(null, {
    status: 303,
    headers: { ...apiHeaders, Location: env.APP_ORIGIN + path },
  });
}

export function createApi(env: BackendEnvironment) {
  const authDb = pool(env.AUTH_DATABASE_URL);
  const appDb = pool(env.PANAM_DATABASE_URL);
  const vaultDb = pool(env.VAULT_DATABASE_URL);
  const auth = setupAuth(env, authDb);
  const storage = new S3Client({
    endpoint: env.AWS_ENDPOINT_URL_S3,
    region: env.AWS_REGION,
    forcePathStyle: true,
    credentials: { accessKeyId: env.AWS_ACCESS_KEY_ID, secretAccessKey: env.AWS_SECRET_ACCESS_KEY },
  });

  const media = { client: storage, bucket: env.PANAM_PRIVATE_BUCKET };
  const objectStorage = objectStorageLifecycle(appDb, media);
  const workspaces = workspaceService(appDb, media);
  const sync = syncService(appDb, media);
  const staging = stagedMigration(appDb, media);
  const imports = financialImports(appDb);
  const classification = financialClassification(appDb);
  const transactionReviews = transactionEmailReview(appDb);
  const statements = statementImports(appDb, env.keys, env.VAULT_ACTIVE_KEY_ID);
  const investmentReviews = investmentImports(appDb, env.keys, env.VAULT_ACTIVE_KEY_ID);
  const retention = retentionService(appDb);
  const reconciliation = reconciliationService(appDb);

  async function authRequest(request: Request, path: string, body?: Record<string, unknown>) {
    const headers = new Headers();
    const cookie = request.headers.get("cookie");
    if (cookie) headers.set("Cookie", cookie);
    if (request.method === "POST") headers.set("Origin", env.APP_ORIGIN);
    if (body) headers.set("Content-Type", "application/json");
    const target = env.APP_ORIGIN + path + new URL(request.url).search;
    const response = await auth.handler(
      new Request(target, {
        method: request.method,
        headers,
        ...(body ? { body: JSON.stringify(body) } : {}),
      }),
    );
    const outgoing = new Headers(apiHeaders);
    for (const value of response.headers.getSetCookie()) outgoing.append("Set-Cookie", value);
    const location = response.headers.get("location");
    if (!response.ok && !location)
      return json({ error: "Authentication could not be completed." }, response.status);
    if (location) outgoing.set("Location", location);
    if (path === "/api/auth/sign-in/social") {
      const result = z.object({ url: z.url() }).parse(await response.json());
      return Response.json(result, { headers: outgoing });
    }
    return new Response(null, { status: location ? response.status : 204, headers: outgoing });
  }

  async function route(request: Request) {
    const method = request.method;
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/$/, "");
    if (containmentEnabled(env)) {
      // optional minimal health: no sensitive processing, no database access
      if (method === "GET" && path === "/api/health")
        return json({ service: "panam-b1", status: "contained" });
      return containmentResponse();
    }
    if (method === "POST" && request.headers.get("origin") !== env.APP_ORIGIN) {
      throw new HttpError(403, "Request origin is invalid.");
    }
    if (method === "GET" && path === "/api/health") return json({ service: "panam-b1" });
    const headers = new Headers();
    const cookie = request.headers.get("cookie");
    if (cookie) headers.set("Cookie", cookie);
    if (method === "POST" && path === "/api/auth/sign-out") {
      const response = await authRequest(request, path, {});
      // Better Auth clears the cookie even if deleting its session fails. Keep it
      // available for a retry until the original cookie can no longer authenticate.
      if (
        response.ok &&
        (await auth.api.getSession({ headers, query: { disableRefresh: true } }))
      ) {
        throw new HttpError(503, "Server sign-out could not be confirmed. Try again.");
      }
      return response;
    }
    const session = await auth.api.getSession({ headers, query: { disableRefresh: true } });

    if (method === "POST" && path === "/api/auth/sign-in/anonymous") {
      if (session) throw new HttpError(409, "Sign out before creating another identity.");
      if (getSessionCookie(headers))
        throw new HttpError(409, "Clear your previous session before starting guest sign-in.");
      await rateLimit(authDb, "guest-signup", 100);
      return authRequest(request, path, {});
    }
    if (method === "POST" && path === "/api/auth/sign-in/social") {
      if (session) throw new HttpError(409, "Link Google from your guest profile.");
      await rateLimit(authDb, "google-signin", 100);
      return authRequest(request, path, {
        provider: "google",
        callbackURL: `${env.APP_ORIGIN}/login/`,
        disableRedirect: true,
      });
    }
    if (method === "GET" && path === "/api/auth/callback/google") {
      if (session) return redirect(env, "/login/?auth=failed");
      return authRequest(request, path);
    }

    const protectedRoutes = new Set([
      "GET /api/session",
      "GET /api/sync/pull",
      "POST /api/sync/push",
      "GET /api/workspace/status",
      "GET /api/workspace",
      "POST /api/workspace",
      "POST /api/guest/recovery-code",
      "POST /api/guest/recover",
      "POST /api/google/link",
      "POST /api/google/link/cancel",
      "POST /api/google/gmail",
      "POST /api/app-lock/recovery/start",
      "POST /api/app-lock/recovery/consume",
      "GET /api/integrations/google/callback",
      "POST /api/google/gmail/check",
      "POST /api/financial-imports/reconcile",
      "GET /api/financial-imports/retention/objects/storage",
      "POST /api/financial-imports/retention/objects/maintenance",
      "GET /api/financial-imports/retention/objects/orphans",
      "GET /api/financial-imports/retention/objects/quota",
      "GET /api/financial-imports/retention/storage",
      "POST /api/financial-imports/retention/cleanup",
      "POST /api/financial-imports/retention/bulk-delete",
    ]);
    const objectId =
      method === "GET" ? path.match(/^\/api\/objects\/([a-f0-9-]+)$/i)?.[1] : undefined;
    const migration =
      method === "POST" &&
      path.match(
        /^\/api\/workspace\/migration\/(start|[a-f0-9]{64}\/(?:chunks\/\d+|publish)|cleanup\/(?:initial|sync))$/,
      )?.[1];
    const statementRoute =
      method === "GET"
        ? path.match(/^\/api\/financial-imports\/statements$/)
        : method === "POST"
          ? path.match(
              /^\/api\/financial-imports\/statements\/(source|extract|decide|source-info|unlock|passwords|reconcile)$/,
            )
          : null;
    const statementPasswordsList =
      method === "GET" && path === "/api/financial-imports/statements/passwords";
    const investmentRoute =
      method === "GET"
        ? path.match(/^\/api\/financial-imports\/investments$/)
        : method === "POST"
          ? path.match(/^\/api\/financial-imports\/investments\/(source|extract|decide|unlock)$/)
          : null;
    const financialImport =
      method === "GET"
        ? (path.match(/^\/api\/financial-imports\/(reviews)$/) ??
          path.match(
            /^\/api\/financial-imports(?:\/(sources|attachment|body|classification)\/([a-f0-9-]{36}))?$/,
          ))
        : method === "POST"
          ? path.match(/^\/api\/financial-imports\/(connect|rule|start|step|stop|reviews)$/)
          : null;
    if (
      !objectId &&
      !migration &&
      !financialImport &&
      !statementRoute &&
      !statementPasswordsList &&
      !investmentRoute &&
      !protectedRoutes.has(`${method} ${path}`)
    )
      throw new HttpError(404, "Endpoint not found.");
    if (!session) {
      if (method === "GET" && path === "/api/integrations/google/callback")
        return redirect(env, "/login/?auth=expired");
      throw new HttpError(401, "Sign in to continue.");
    }

    if (financialImport || statementRoute || statementPasswordsList || investmentRoute) {
      const { ownerId, guest } = await currentOwner(authDb, session);
      if (financialImport && guest)
        throw new HttpError(403, "Link Google from your profile to use Financial Imports.");
      if (request.headers.get("x-panam-workspace-owner") !== ownerId)
        throw new HttpError(409, "The signed-in workspace changed.");
      if (investmentRoute) {
        if (method === "GET") {
          const offset = z.coerce
            .number()
            .int()
            .min(0)
            .max(100_000)
            .safeParse(url.searchParams.get("offset") ?? "0");
          if (!offset.success) throw new HttpError(400, "Invalid history page.");
          return json(await investmentReviews.list(ownerId, offset.data));
        }
        const operation = investmentRoute[1];
        if (operation === "source") return json(await investmentReviews.source(ownerId, request));
        if (operation === "extract") return json(await investmentReviews.extract(ownerId, request));
        if (operation === "decide") return json(await investmentReviews.decide(ownerId, request));
        if (operation === "unlock") return json(await investmentReviews.unlock(ownerId, request));
      }
      if (statementPasswordsList) return json(await statements.listPasswords(ownerId));
      if (statementRoute) {
        const offset = z.coerce
          .number()
          .int()
          .min(0)
          .max(100_000)
          .safeParse(url.searchParams.get("offset") ?? "0");
        if (!offset.success) throw new HttpError(400, "Invalid history page.");
        if (method === "GET") return json(await statements.list(ownerId, offset.data));
        const operation = statementRoute[1];
        if (operation === "source") return json(await statements.source(ownerId, request));
        if (operation === "source-info") {
          const input = z
            .object({ attachmentId: z.uuid() })
            .parse(await request.json().catch(() => null));
          return json(await transactionReviews.source(ownerId, input.attachmentId));
        }
        if (operation === "extract") return json(await statements.saveExtraction(ownerId, request));
        if (operation === "decide") return json(await statements.decide(ownerId, request));
        if (operation === "unlock") return json(await statements.unlock(ownerId, request));
        if (operation === "passwords") return json(await statements.passwords(ownerId, request));
        if (operation === "reconcile") return json(await statements.reconcile(ownerId, request));
      }
      const subject = await linkedSubject(authDb, session.user.id);
      const action = financialImport?.[1];
      const offset = z.coerce
        .number()
        .int()
        .min(0)
        .max(100_000)
        .safeParse(url.searchParams.get("offset") ?? "0");
      if (!offset.success) throw new HttpError(400, "Invalid history page.");
      if (action === "reviews")
        return json(
          method === "GET"
            ? await transactionReviews.list(ownerId, offset.data)
            : await transactionReviews.decide(ownerId, request),
        );
      if (action === "connect") {
        await rateLimit(authDb, `google-consent:${session.user.id}`, 12);
        return json({
          url: await startGoogle(authDb, env, session, { purpose: "gmail", returnToImports: true }),
        });
      }
      if (action === "rule") {
        await imports.save(ownerId, request);
        return json({ saved: true });
      }
      if (action === "start") {
        const verification = verificationScope(env.PANAM_GMAIL_VERIFICATION, session.user.email);
        if ((await gmailConnection(vaultDb, ownerId, subject)) !== "connected")
          throw new HttpError(409, "Connect Gmail before fetching.");
        return json(await imports.start(ownerId, subject, request, verification));
      }
      if (action === "step")
        return json(
          await imports.step(
            ownerId,
            subject,
            () => refreshGmailToken(vaultDb, env, ownerId, subject),
            request,
            verificationScope(env.PANAM_GMAIL_VERIFICATION, session.user.email),
          ),
        );
      if (action === "stop") {
        await imports.stop(ownerId, request);
        return json({ stopped: true });
      }
      if (action) {
        const id = z.uuid().safeParse(financialImport[2]);
        if (!id.success) throw new HttpError(404, "Source not found.");
        if (action === "sources") return json(await imports.sources(ownerId, id.data, offset.data));
        if (action === "classification")
          return json(await classification.message(ownerId, id.data));
        if (action === "body") return json({ body: await imports.body(ownerId, id.data) });
        const file = await imports.attachment(ownerId, id.data);
        const name = file.filename.replace(/[^a-zA-Z0-9._ -]/g, "_");
        return new Response(new Uint8Array(file.bytes), {
          headers: {
            ...apiHeaders,
            "Content-Type": "application/octet-stream",
            "Content-Disposition": `attachment; filename="${name}"`,
            "Content-Security-Policy": "default-src 'none'; sandbox",
          },
        });
      }
      const [state, connection] = await Promise.all([
        imports.overview(ownerId, offset.data),
        gmailConnection(vaultDb, ownerId, subject),
      ]);
      return json({ ...state, connection, email: session.user.email });
    }

    // B4.4a authenticated owner-scoped cross-source reconciliation preview (no mutation; no auto-merge).
    if (method === "POST" && path === "/api/financial-imports/reconcile") {
      const { ownerId } = await currentOwner(authDb, session);
      if (request.headers.get("x-panam-workspace-owner") !== ownerId)
        throw new HttpError(409, "The signed-in workspace changed.");
      const body = await request.json().catch(() => null);
      const parsed = z
        .object({
          accountId: z.string().nullable(),
          amountMinor: z.number().int().nonnegative(),
          direction: z.enum(["credit", "debit"]),
          localDate: z.string(),
          merchantName: z.string().nullable().optional(),
          reference: z.string().nullable().optional(),
          referenceKey: z.string().nullable().optional(),
          fingerprint: z.string().nullable().optional(),
          sourceId: z.string().nullable().optional(),
          sourceKind: z.string().nullable().optional(),
          description: z.string().nullable().optional(),
        })
        .safeParse(body);
      if (!parsed.success) throw new HttpError(400, "Check reconciliation fields.");
      const d = parsed.data;
      return json(
        await reconciliation.reconcile(ownerId, {
          accountId: d.accountId,
          amountMinor: d.amountMinor,
          direction: d.direction,
          localDate: d.localDate,
          ...(d.merchantName !== undefined ? { merchantName: d.merchantName } : {}),
          ...(d.reference !== undefined ? { reference: d.reference } : {}),
          ...(d.referenceKey !== undefined ? { referenceKey: d.referenceKey } : {}),
          ...(d.fingerprint !== undefined ? { fingerprint: d.fingerprint } : {}),
          ...(d.sourceId !== undefined ? { sourceId: d.sourceId } : {}),
          ...(d.description !== undefined ? { description: d.description } : {}),
        }),
      );
    }

    // B5.1a.1 authenticated owner-scoped object-storage lifecycle + orphan maintenance + storage usage.
    // No production cleanup execution; no cross-owner; no unrestricted bucket-wide; dry-run default.
    if (path.startsWith("/api/financial-imports/retention/objects")) {
      const { ownerId } = await currentOwner(authDb, session);
      if (request.headers.get("x-panam-workspace-owner") !== ownerId)
        throw new HttpError(409, "The signed-in workspace changed.");
      if (method === "GET" && path === "/api/financial-imports/retention/objects/storage")
        return json(await objectStorage.storageUsage(ownerId));
      if (method === "POST" && path === "/api/financial-imports/retention/objects/maintenance") {
        const body = z
          .object({
            dryRun: z.boolean().optional(),
            graceHours: z.number().nonnegative().optional(),
            limit: z.number().int().positive().max(200).optional(),
            cursor: z.string().optional(),
          })
          .safeParse(await request.json().catch(() => ({})));
        if (!body.success) throw new HttpError(400, "Check object maintenance options.");
        const d = body.data;
        return json(
          await objectStorage.runMaintenance(ownerId, {
            ...(d.dryRun !== undefined ? { dryRun: d.dryRun } : {}),
            ...(d.graceHours !== undefined ? { graceHours: d.graceHours } : {}),
            ...(d.limit !== undefined ? { limit: d.limit } : {}),
            ...(d.cursor !== undefined ? { cursor: d.cursor } : {}),
          }),
        );
      }
      if (method === "GET" && path === "/api/financial-imports/retention/objects/quota")
        return json(await objectStorage.quota(ownerId));
      if (method === "GET" && path === "/api/financial-imports/retention/objects/orphans") {
        const q = url.searchParams;
        return json(
          await objectStorage.inventoryAndOrphans(ownerId, {
            ...(q.get("cursor") ? { cursor: q.get("cursor")! } : {}),
            ...(q.get("limit")
              ? { limit: Math.min(200, Math.max(1, Number(q.get("limit")))) }
              : {}),
          }),
        );
      }
      throw new HttpError(404, "Endpoint not found.");
    }

    // B5.1a authenticated owner-scoped retention maintenance + bulk source deletion.
    const retentionRoute =
      method === "GET" && path === "/api/financial-imports/retention/storage"
        ? "storage"
        : method === "POST" && path === "/api/financial-imports/retention/cleanup"
          ? "cleanup"
          : method === "POST" && path === "/api/financial-imports/retention/bulk-delete"
            ? "bulk-delete"
            : null;
    if (retentionRoute) {
      const { ownerId } = await currentOwner(authDb, session);
      if (request.headers.get("x-panam-workspace-owner") !== ownerId)
        throw new HttpError(409, "The signed-in workspace changed.");
      if (retentionRoute === "storage") return json(await retention.storageUsage(ownerId));
      if (retentionRoute === "cleanup") {
        const body = z
          .object({
            dryRun: z.boolean().optional(),
            graceHours: z.number().nonnegative().optional(),
            limit: z.number().int().positive().max(200).optional(),
          })
          .safeParse(await request.json().catch(() => ({})));
        if (!body.success) throw new HttpError(400, "Check cleanup options.");
        return json(await retention.cleanup(ownerId, body.data));
      }
      const input = retentionBulkSchema.safeParse(await request.json().catch(() => null));
      if (!input.success) throw new HttpError(400, "Check bulk deletion.");
      return json(await retention.bulkDeleteSources(ownerId, input.data.kind, input.data.ids));
    }

    if (migration) {
      const { ownerId } = await currentOwner(authDb, session);
      if (request.headers.get("x-panam-workspace-owner") !== ownerId)
        throw new HttpError(409, "The signed-in workspace changed.");
      if (migration === "start") return json(await staging.start(ownerId, request));
      const [manifest, action, ordinal] = migration.split("/");
      if (manifest === "cleanup")
        return json(
          await staging.cleanup(
            ownerId,
            action === "initial" ? "initial" : "sync",
            url.searchParams.get("cursor") ?? undefined,
          ),
        );
      if (action === "publish") return json(await staging.publish(ownerId, manifest!));
      return json(await staging.chunk(ownerId, request, manifest!, Number(ordinal)));
    }

    if (path === "/api/sync/pull" || path === "/api/sync/push") {
      const { ownerId } = await currentOwner(authDb, session);
      if (request.headers.get("x-panam-workspace-owner") !== ownerId)
        throw new HttpError(409, "The signed-in workspace changed.");
      const result =
        method === "GET" ? await sync.pull(ownerId, url) : await sync.push(ownerId, request);
      return json(result);
    }
    if (path === "/api/workspace/status" || path === "/api/workspace") {
      const { ownerId } = await currentOwner(authDb, session);
      const expectedOwner = request.headers.get("x-panam-workspace-owner");
      if (expectedOwner !== null && expectedOwner !== ownerId)
        throw new HttpError(409, "The signed-in workspace changed.");
      if (path.endsWith("/status"))
        return json({ ownerId, committed: await workspaces.status(ownerId) });
      if (method === "GET") {
        const after = Number(url.searchParams.get("after") ?? 0);
        if (!Number.isSafeInteger(after) || after < 0)
          throw new HttpError(400, "Invalid review cursor.");
        return json(
          await workspaces.download(
            ownerId,
            url.searchParams.get("review") === "1" ? after : false,
          ),
        );
      }
      if (request.headers.get("x-panam-workspace-owner") !== ownerId) {
        throw new HttpError(409, "The signed-in workspace changed. Review the migration again.");
      }
      return json(await workspaces.publish(ownerId, await readWorkspaceInput(request)));
    }
    if (method === "GET" && path === "/api/session") {
      const owner =
        url.searchParams.get("existing") === "1"
          ? await currentOwner(authDb, session, false)
          : await currentOwner(authDb, session);
      if (!owner) return new Response(null, { status: 204, headers: apiHeaders });
      return json({
        ...owner,
        appLockRecoveryEligible:
          !owner.guest && (await canRecoverAppLock(authDb, session, owner.ownerId)),
      });
    }
    if (method === "POST" && path === "/api/guest/recovery-code") {
      await rateLimit(authDb, `guest-issue:${session.user.id}`, 5);
      return json({
        code: await newRecoveryCode(
          authDb,
          env,
          session,
          request.headers.get("x-panam-workspace-owner"),
        ),
      });
    }
    if (method === "POST" && path === "/api/guest/recover") {
      const reader = request.body?.getReader();
      if (!reader) throw new HttpError(400, "Enter a valid recovery code.");
      let body = "";
      const decoder = new TextDecoder();
      try {
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) break;
          body += decoder.decode(chunk.value, { stream: true });
          if (body.length > 256) throw new HttpError(413, "Request is too large.");
        }
        body += decoder.decode();
        const parsed = recoverySchema.parse(JSON.parse(body));
        return json({ code: await recoverGuest(authDb, env, session, parsed.code) });
      } catch (error) {
        if (error instanceof SyntaxError || error instanceof z.ZodError)
          throw new HttpError(400, "Enter a valid recovery code.");
        throw error;
      } finally {
        await reader.cancel();
      }
    }
    if (method === "POST" && path.startsWith("/api/app-lock/recovery/")) {
      const start = path.endsWith("/start");
      await rateLimit(
        authDb,
        `app-lock-recovery:${start ? "start" : "consume"}:${session.user.id}`,
        8,
      );
      const input = z
        .object({
          ownerId: z.uuid(),
          browserBinding: z.string().regex(/^[a-f0-9]{64}$/),
        })
        .safeParse({
          ownerId: request.headers.get("x-panam-workspace-owner"),
          browserBinding: request.headers.get("x-panam-recovery-binding"),
        });
      if (!input.success) throw new HttpError(400, "This recovery request is invalid.");
      const { ownerId, browserBinding } = input.data;
      if (start)
        return json({
          url: await startGoogle(authDb, env, session, {
            purpose: "recovery",
            ownerId,
            browserBinding,
          }),
        });
      await consumeGoogleRecovery(authDb, session, ownerId, browserBinding);
      return new Response(null, { status: 204, headers: apiHeaders });
    }
    if (method === "POST" && (path === "/api/google/link" || path === "/api/google/gmail")) {
      await rateLimit(authDb, `google-consent:${session.user.id}`, 12);
      return json({
        url: await startGoogle(authDb, env, session, {
          purpose: path.endsWith("/link") ? "link" : "gmail",
          expectedOwner: request.headers.get("x-panam-workspace-owner"),
        }),
      });
    }
    if (method === "POST" && path === "/api/google/link/cancel") {
      const owner = await currentOwner(authDb, session, false);
      if (owner?.ownerId !== request.headers.get("x-panam-workspace-owner"))
        throw new HttpError(409, "The signed-in workspace changed.");
      await cancelGoogleLink(authDb, session);
      return new Response(null, { status: 204, headers: apiHeaders });
    }
    if (method === "GET" && path === "/api/integrations/google/callback") {
      let destination = "/profile/";
      let recovery = false;
      try {
        const result = await finishGoogle(
          authDb,
          vaultDb,
          env,
          session,
          url.searchParams,
          (target) => {
            if (target === "imports") destination = "/email/";
            if (target === "link") destination = "/login/";
            if (target === "recovery") recovery = true;
          },
        );
        if (result === "recovery-verified")
          return redirect(env, "/today/?app-lock-recovery=verified");
        if (result === "linked") {
          const signedOut = await authRequest(
            new Request(request.url, { method: "POST", headers }),
            "/api/auth/sign-out",
            {},
          ).catch(() => null);
          const response = redirect(env, "/login/?auth=linked");
          for (const value of signedOut?.headers.getSetCookie() ?? [])
            response.headers.append("Set-Cookie", value);
          return response;
        }
        if (result === "link-canceled") return redirect(env, "/login/?auth=canceled");
        return redirect(env, `${destination}?auth=gmail-connected`);
      } catch (error) {
        if (error instanceof HttpError && error.status === 401)
          return redirect(env, "/login/?auth=expired");
        if (recovery) return redirect(env, "/today/?app-lock-recovery=failed");
        const code =
          error instanceof HttpError && error.status === 409
            ? "conflict"
            : error instanceof HttpError && error.status === 403
              ? "consent"
              : "failed";
        return redirect(env, `${destination}?auth=${code}`);
      }
    }
    if (method === "POST" && path === "/api/google/gmail/check") {
      await rateLimit(authDb, `gmail-check:${session.user.id}`, 12);
      return json({ connected: await checkGmail(authDb, vaultDb, env, session) });
    }
    const validObject = z.uuid().safeParse(objectId);
    if (!validObject.success) throw new HttpError(404, "Object not found.");
    const { ownerId } = await currentOwner(authDb, session);
    const row = await withOwner(appDb, ownerId, async (client) => {
      const { rows } = await client.query<{ object_key: string }>(
        "SELECT object_key FROM panam.objects WHERE id = $1 AND status = 'ready'",
        [validObject.data],
      );
      return rows[0];
    });
    if (!row) throw new HttpError(404, "Object not found.");
    const command = new GetObjectCommand({ Bucket: env.PANAM_PRIVATE_BUCKET, Key: row.object_key });
    return json({ url: await getSignedUrl(storage, command, { expiresIn: 60 }) });
  }

  return {
    async fetch(request: Request) {
      try {
        if (containmentEnabled(env)) {
          const url = new URL(request.url);
          const path = url.pathname.replace(/\/$/, "");
          if (request.method === "GET" && path === "/api/health")
            return json({ service: "panam-b1", status: "contained" });
          return containmentResponse();
        }
        return await route(request);
      } catch (error) {
        if (error instanceof HttpError) return json({ error: error.message }, error.status);
        return json({ error: "The service could not complete this request." }, 503);
      }
    },
    async close() {
      await Promise.all([appDb.end(), authDb.end(), vaultDb.end()]);
      storage.destroy();
    },
  };
}

let api: ReturnType<typeof createApi> | undefined;
const panamFunction = {
  fetch(request: Request) {
    const env = backendEnvironment(process.env);
    if (containmentEnabled(env)) {
      const url = new URL(request.url);
      const path = url.pathname.replace(/\/$/, "");
      if (request.method === "GET" && path === "/api/health")
        return json({ service: "panam-b1", status: "contained" });
      return containmentResponse();
    }
    api ??= createApi(env);
    return api.fetch(request);
  },
};

export default panamFunction;
