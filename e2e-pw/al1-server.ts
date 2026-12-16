import { createHash } from "node:crypto";

import { workspaceText, type Workspace } from "../src/data/cloud/workspace";
import { serveCr3Export } from "./cr3-server";

type SessionMode = "valid" | "invalid" | "expired" | "unauthorized" | "unavailable";
const sessionCookie = "panam_dep1_fixture";

export async function serveAl1Export(initialOwner: string) {
  const server = await serveCr3Export("out");
  const expiresAt = Date.now() + 60 * 60 * 1000;
  const workspaces = new Map<string, { epoch: string; workspace: Workspace; digest: string }>();
  let nextOwner = initialOwner;
  let mode: SessionMode = "valid";
  const requests: { path: string; method: string; destination: string | null; owner?: string }[] =
    [];

  const sessionBodies = new Map<string, unknown>();
  const headers = { "Cache-Control": "private, no-store" };
  const json = (body: unknown, status = 200) => Response.json(body, { status, headers });
  function sessionFor(ownerId: string) {
    return { ownerId, guest: true, expiresAt, appLockRecoveryEligible: false };
  }

  function sessionResponse(body: unknown, status = 200) {
    // The browser can redirect after a rejection and discard the DevTools response body.
    // Correlate the response observed by Playwright with the JSON sent on the wire.
    const id = String(requests.length);
    sessionBodies.set(id, body);
    return Response.json(body, { status, headers: { ...headers, "X-Panam-Fixture-Reply": id } });
  }

  server.installApi({
    async fetch(request) {
      const { pathname } = new URL(request.url);
      const { method } = request;
      const owner = request.headers
        .get("cookie")
        ?.split(/;\s*/)
        .find((cookie) => cookie.startsWith(sessionCookie + "="))
        ?.slice(sessionCookie.length + 1);
      requests.push({
        path: pathname,
        method,
        destination: request.headers.get("sec-fetch-dest"),
        ...(owner ? { owner } : {}),
      });

      if (method === "POST" && pathname === "/api/auth/sign-out")
        return new Response(null, {
          status: 204,
          headers: {
            ...headers,
            "Set-Cookie": `${sessionCookie}=; Max-Age=0; Path=/; HttpOnly; SameSite=Strict`,
          },
        });
      if (method === "POST" && pathname === "/api/auth/sign-in/anonymous")
        return new Response(null, {
          status: 204,
          headers: {
            ...headers,
            "Set-Cookie": `${sessionCookie}=${nextOwner}; Max-Age=3600; Path=/; HttpOnly; SameSite=Strict`,
          },
        });

      const rejection = !owner || !workspaces.has(owner) || mode === "unauthorized";
      if (method === "GET" && pathname === "/api/session") {
        if (rejection) return sessionResponse({ error: "Sign in required." }, 401);
        if (mode === "unavailable") return sessionResponse({ error: "Unavailable." }, 503);
        const session = sessionFor(owner);
        if (mode === "invalid") return sessionResponse({ ...session, guest: "invalid" });
        if (mode === "expired")
          return sessionResponse({ ...session, expiresAt: expiresAt - 7_200_000 });
        return sessionResponse(session);
      }

      if (rejection) return json({ error: "Sign in required." }, 401);
      if (mode === "unavailable") return json({ error: "Unavailable." }, 503);
      if (request.headers.get("x-panam-workspace-owner") !== owner)
        return json({ error: "Workspace changed." }, 409);
      const { workspace, epoch, digest } = workspaces.get(owner)!;
      if (method === "GET" && pathname === "/api/workspace/status")
        return json({ ownerId: owner, committed: { id: epoch, digest } });
      if (method === "GET" && pathname === "/api/workspace")
        return json({
          ownerId: owner,
          id: epoch,
          digest,
          workspace,
          checkpoint: { epoch, revision: 0 },
        });
      if (method === "GET" && pathname === "/api/sync/pull")
        return json({ epoch, commits: [], more: false });
      // Persisted commands must survive reconnect and retry without an acknowledgement.
      if (method === "POST" && pathname === "/api/sync/push")
        return json({ error: "Retry later." }, 503);
      return json({ error: "Unknown fixture endpoint." }, 404);
    },
    async close() {},
  });

  return {
    ...server,
    requests,
    sessionFor,
    sessionBodies,
    addWorkspace(ownerId: string, epoch: string, workspace: Workspace) {
      const digest = createHash("sha256").update(workspaceText(workspace)).digest("hex");
      workspaces.set(ownerId, { epoch, workspace, digest });
      return digest;
    },
    signInNextAs: (ownerId: string) => {
      nextOwner = ownerId;
    },
    setSessionMode: (value: SessionMode) => {
      mode = value;
    },
  };
}
