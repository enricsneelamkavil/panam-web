import "fake-indexeddb/auto";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, resolve } from "node:path";
import type { AddressInfo } from "node:net";
import {
  chromium,
  expect as browserExpect,
  type BrowserContext,
  type Page,
} from "@playwright/test";
import { describe, expect, it } from "vitest";

import { captureWorkspace } from "../src/data/repositories/cloud-workspace";
import { unitOfWorkFor } from "../src/data/repositories/unit-of-work";
import { createTestDatabase } from "../src/data/testing/harness";
import { backendEnvironment } from "./env";
import { createApi } from "./index";
import { pool } from "./db";

const mime: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".woff2": "font/woff2",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".json": "application/json",
};

async function serveExport() {
  const root = resolve("out");
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url!, origin);
      if (url.pathname.startsWith("/api/")) {
        const headers = new Headers();
        for (const [key, value] of Object.entries(req.headers))
          if (typeof value === "string") headers.set(key, value);
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.from(chunk));
        const bytes = Buffer.concat(chunks);
        const response = await api.fetch(
          new Request(url, {
            method: req.method ?? "GET",
            headers,
            ...(bytes.length ? { body: new Uint8Array(bytes) } : {}),
          }),
        );
        res.statusCode = response.status;
        response.headers.forEach((value, key) => {
          if (key !== "set-cookie") res.setHeader(key, value);
        });
        if (response.headers.has("set-cookie"))
          res.setHeader("set-cookie", response.headers.getSetCookie());
        res.end(Buffer.from(await response.arrayBuffer()));
        return;
      }
      const path = resolve(
        root,
        "." + decodeURIComponent(url.pathname),
        url.pathname.endsWith("/") ? "index.html" : "",
      );
      if (!path.startsWith(root + "/")) {
        res.writeHead(404).end();
        return;
      }
      const body = await readFile(path);
      res.setHeader("content-type", mime[extname(path)] ?? "text/plain");
      res.end(body);
    } catch {
      if (!res.headersSent) res.writeHead(404);
      res.end();
    }
  });
  await new Promise<void>((done, reject) => {
    server.once("error", reject);
    server.listen(0, done);
  });
  const origin = `http://localhost:${(server.address() as AddressInfo).port}`;
  const env = backendEnvironment({ ...process.env, APP_ORIGIN: origin, BETTER_AUTH_URL: origin });
  const api = createApi(env);
  return {
    origin,
    env,
    async close() {
      server.closeAllConnections();
      await new Promise((done) => server.close(done));
      await api.close();
    },
  };
}

describe.skipIf(process.env.PANAM_B23_BROWSER_TEST !== "true")(
  "B2.3 Chromium with isolated Neon",
  () => {
    it("recovers offline writes, lost replies and expired sessions across browser contexts", async () => {
      if (process.env.NEON_BRANCH_ID !== "br-icy-star-biwr5ffz")
        throw new Error("Use isolated Neon.");
      const browser = await chromium.launch();
      const server = await serveExport();
      const authDb = pool(server.env.AUTH_DATABASE_URL);
      const fixture = await createTestDatabase();
      const context = await browser.newContext({ baseURL: server.origin, serviceWorkers: "block" });
      const post = (
        c: BrowserContext,
        path: string,
        opts: { data?: object; headers?: Record<string, string> } = {},
      ) => c.request.post(path, { ...opts, headers: { origin: server.origin, ...opts.headers } });
      async function guest(c: BrowserContext) {
        expect((await post(c, "/api/auth/sign-in/anonymous")).status()).toBe(204);
      }
      async function cloudOwner(c: BrowserContext) {
        return ((await (await c.request.get("/api/session")).json()) as { ownerId: string })
          .ownerId;
      }
      async function openCloud(page: Page) {
        await page.goto("/backup/");
        const claim = page.getByRole("button", { name: "Use this device’s workspace" });
        if (
          (await claim
            .or(page.getByRole("button", { name: "Open cloud copy" }))
            .first()
            .isVisible()) &&
          (await claim.isVisible())
        )
          await claim.click();
        else {
          await browserExpect(
            claim.or(page.getByRole("button", { name: "Open cloud copy" })).first(),
          ).toBeVisible();
          if (await claim.isVisible()) await claim.click();
        }
        await page.getByRole("button", { name: "Open cloud copy" }).click();
        await browserExpect(
          page.getByRole("button", { name: "Return to original workspace" }),
        ).toBeVisible({ timeout: 25_000 });
      }
      async function edit(page: Page, id: string, name: string) {
        await page.goto(`/accounts/detail/edit/?id=${id}`);
        await page.getByLabel("Account name").fill(name);
        await page.getByRole("button", { name: "Save changes" }).click();
        await browserExpect(page.getByText(name, { exact: true })).toBeVisible();
      }
      async function cloudName(account: string) {
        const response = await context.request.get("/api/workspace");
        if (!response.ok()) return response.status();
        return (
          (await response.json()) as {
            workspace: { backup: { accounts: { id: string; name: string }[] } };
          }
        ).workspace.backup.accounts.find(({ id }) => id === account)?.name;
      }
      try {
        const uow = unitOfWorkFor(fixture.db);
        const account = await uow.accounts.create({
          name: "Synthetic bank",
          type: "bank",
          balanceMinor: 25_000,
        });
        await guest(context);
        const ownerId = await cloudOwner(context);
        expect(
          (
            await post(context, "/api/workspace", {
              data: await captureWorkspace(uow.ctx),
              headers: { "x-panam-workspace-owner": ownerId },
            })
          ).status(),
        ).toBe(200);
        const recovery = (await (await post(context, "/api/guest/recovery-code")).json())
          .code as string;
        const second = await browser.newContext({
          baseURL: server.origin,
          serviceWorkers: "block",
          storageState: { cookies: await context.cookies(), origins: [] },
        });
        const a = await context.newPage();
        const b = await second.newPage();
        await openCloud(a);
        await openCloud(b);

        // An offline mutation survives a reload with the static shell reachable and API requests failing.
        await a.route("**/api/**", (route) => route.abort("internetdisconnected"));
        await edit(a, account.id, "Offline bank");
        await a.reload();
        await browserExpect(a.getByText("Offline bank", { exact: true })).toBeVisible();
        expect(await cloudName(account.id)).toBe("Synthetic bank");
        await edit(b, account.id, "Other device");
        await browserExpect
          .poll(() => cloudName(account.id), { timeout: 20_000 })
          .toBe("Other device");
        await a.unroute("**/api/**");
        await a.getByRole("button", { name: "Sync now" }).click();
        await a.getByRole("button", { name: "Review", exact: true }).click();
        const review = a.getByRole("dialog", { name: "Review sync conflicts" });
        await review.getByRole("button", { name: "Reapply local change" }).click();
        await review.getByRole("button", { name: "Apply choices and sync" }).click();
        await browserExpect
          .poll(() => cloudName(account.id), { timeout: 20_000 })
          .toBe("Offline bank");

        // Two tabs use one queue. Lose a successful HTTP response and retry the same command.
        const tab = await context.newPage();
        await tab.goto("/accounts/");
        await browserExpect(tab.getByText("Offline bank", { exact: true })).toBeVisible();
        let lost = false;
        await context.route("**/api/sync/push", async (route) => {
          if (!lost) {
            lost = true;
            const response = await route.fetch();
            expect(response.status()).toBe(200);
            await route.abort("connectionreset");
          } else await route.continue();
        });
        await edit(a, account.id, "Retry bank");
        await browserExpect
          .poll(() => cloudName(account.id), { timeout: 25_000 })
          .toBe("Retry bank");
        await browserExpect(a.getByRole("status").filter({ hasText: /^Synced$/ })).toBeVisible({
          timeout: 25_000,
        });
        expect(lost).toBe(true);
        await context.unroute("**/api/sync/push");

        // Expire the actual server session with an unsent local edit.
        await context.route("**/api/sync/push", (route) => route.abort("internetdisconnected"));
        await edit(a, account.id, "Awaiting sign in");
        const cookie = (await context.cookies()).find(({ name }) =>
          name.includes("session_token"),
        )!;
        const token = decodeURIComponent(cookie.value).split(".")[0];
        const invalidated = await authDb.query(
          'UPDATE public.session SET "expiresAt"=now() WHERE token=$1',
          [token],
        );
        expect(invalidated.rowCount).toBe(1);
        await a.reload();
        await browserExpect(a).toHaveURL(/\/login\//, { timeout: 20_000 });
        await context.clearCookies();
        await guest(context);
        const recovered = await post(context, "/api/guest/recover", { data: { code: recovery } });
        expect(recovered.status()).toBe(200);
        const nextCode = (await recovered.json()).code as string;
        expect(await cloudOwner(context)).toBe(ownerId);
        await context.unroute("**/api/sync/push");
        await a.goto("/accounts/");
        await browserExpect
          .poll(() => cloudName(account.id), { timeout: 25_000 })
          .toBe("Awaiting sign in");

        // A denied database open in a separate tab must leave the existing cache usable.
        const denied = await context.newPage();
        await denied.addInitScript(() => {
          IDBFactory.prototype.open = () => {
            throw new DOMException("Fixture storage denial", "SecurityError");
          };
        });
        await denied.goto("/accounts/");
        await browserExpect(
          denied.getByRole("alert").filter({
            hasText: "Could not verify your session or open the workspace",
          }),
        ).toBeVisible();
        await denied.close();
        await browserExpect(a.getByText("Awaiting sign in", { exact: true })).toBeVisible();

        await context.route("**/api/sync/push", (route) => route.abort("internetdisconnected"));
        await edit(a, account.id, "Pending while switched");
        await a.goto("/profile/");
        await a.getByRole("button", { name: "Sign out", exact: true }).click();
        await browserExpect(a).toHaveURL(/\/login\//);
        await guest(context);
        expect(await cloudOwner(context)).not.toBe(ownerId);
        await a.goto("/accounts/");
        await browserExpect(
          a.getByRole("heading", { name: "Accounts", exact: true, level: 1 }),
        ).toBeVisible();
        await browserExpect(a.getByText("Pending while switched", { exact: true })).toHaveCount(0);
        expect((await context.request.get("/api/workspace")).status()).toBe(404);
        expect((await post(context, "/api/auth/sign-out")).status()).toBe(204);
        await guest(context);
        expect(
          (await post(context, "/api/guest/recover", { data: { code: nextCode } })).status(),
        ).toBe(200);
        await context.unroute("**/api/sync/push");
        await a.goto("/accounts/");
        await browserExpect
          .poll(() => cloudName(account.id), { timeout: 25_000 })
          .toBe("Pending while switched");
      } finally {
        await browser.close();
        await authDb.end();
        await fixture.destroy();
        await server.close();
      }
    }, 180_000);
  },
);
