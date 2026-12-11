import { createHash } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";

import { serveCr3Export, startCr3Database } from "../e2e-pw/cr3-server";
import { validateWorkspace, workspaceTables, workspaceText } from "../src/data/cloud/workspace";
import { defaultSettings } from "../src/domain/models/supporting";
import { finishLocalOnboarding, waitForServiceWorker } from "./helpers";

const cloudExport = process.env.PANAM_CL4_CLOUD_EXPORT;
const localExport = process.env.PANAM_CL4_LOCAL_EXPORT;
const postgresBin = process.env.PANAM_CL4_PG_BIN;
const ownerId = "00000000-0000-4000-8000-000000000001";
const epoch = "00000000-0000-4000-8000-000000000002";

function overview(page: Page) {
  return page.getByRole("heading", { name: "Overview", exact: true, level: 1 });
}

function accounts(page: Page) {
  return page.getByRole("heading", { name: "Accounts", exact: true, level: 1 });
}

function google(page: Page) {
  return page.getByRole("button", { name: "Sign in with Google" });
}

function guest(page: Page) {
  return page.getByRole("button", { name: "Continue as guest" });
}

function hold() {
  let release!: () => void;
  const pending = new Promise<void>((done) => {
    release = done;
  });
  return { pending, release };
}

test.describe("cloud entry without service workers", () => {
  test.use({ serviceWorkers: "block" });

  test("gates direct navigation and refresh through authorization, mocked Google sign-in and workspace hydration", async ({
    page,
  }) => {
    test.skip(!cloudExport, "Requires a cloud-enabled static export.");
    const server = await serveCr3Export(cloudExport!);
    const waitingForSession = hold();
    const waitingForWorkspace = hold();
    const workspace = validateWorkspace({
      version: 1,
      backup: {
        ...Object.fromEntries(Object.keys(workspaceTables).map((table) => [table, []])),
        settings: defaultSettings(0),
      },
      importBatches: [],
      importCandidates: [],
      jobRuns: [],
      syncLog: [],
    });
    const digest = createHash("sha256").update(workspaceText(workspace)).digest("hex");
    let session: "absent" | "active" | "expired" = "absent";
    let sessionRequests = 0;
    let downloads = 0;
    let googleRequests = 0;
    try {
      server.installApi({
        close: async () => {},
        async fetch(request) {
          const path = new URL(request.url).pathname;
          if (path === "/api/session") {
            sessionRequests += 1;
            await waitingForSession.pending;
            return session === "absent"
              ? new Response(null, { status: 401 })
              : Response.json({
                  ownerId,
                  guest: false,
                  expiresAt: session === "expired" ? 1 : Date.now() + 60_000,
                });
          }
          if (path === "/api/auth/sign-out") {
            session = "absent";
            return new Response(null, { status: 204 });
          }
          if (path === "/api/workspace" && request.method === "GET") {
            downloads += 1;
            await waitingForWorkspace.pending;
            return Response.json({
              ownerId,
              id: epoch,
              digest,
              checkpoint: { epoch, revision: 0 },
              workspace,
            });
          }
          if (path === "/api/sync/pull") return Response.json({ epoch, more: false, commits: [] });
          return new Response(null, { status: 404 });
        },
      });
      const hydrationErrors: string[] = [];
      page.on("pageerror", (error) => hydrationErrors.push(error.message));
      await page.context().addInitScript(() => {
        new MutationObserver(() => {
          const heading = document.querySelector("main h1")?.textContent;
          if (heading === "Accounts" || heading === "Overview")
            document.documentElement.dataset.financialMounted = "true";
          if (heading === "Welcome to Panam")
            document.documentElement.dataset.loginMounted = "true";
        }).observe(document, { subtree: true, childList: true });
      });

      await page.goto(server.origin + "/accounts/");
      await expect(page.getByText("Checking your session…")).toBeVisible();
      await expect.poll(() => sessionRequests).toBe(1);
      await expect(accounts(page)).toHaveCount(0);
      await expect(page.locator("html")).not.toHaveAttribute("data-financial-mounted", "true");
      await page.reload();
      await expect.poll(() => sessionRequests).toBe(2);
      await expect(accounts(page)).toHaveCount(0);
      await expect(page.locator("html")).not.toHaveAttribute("data-financial-mounted", "true");
      waitingForSession.release();

      await expect(page).toHaveURL(/\/login\/$/);
      await expect(google(page)).toBeVisible();
      await expect(guest(page)).toBeVisible();
      await expect(page.getByRole("button", { name: "Continue without an account" })).toHaveCount(
        0,
      );
      expect(downloads).toBe(0);

      await page.route(
        "**/api/auth/sign-in/social",
        (route) => {
          return route.fulfill({ json: { url: server.origin + "/login/?auth=failed" } });
        },
        { times: 1 },
      );
      await google(page).click();
      await expect(page.getByText("Google sign-in could not be completed.")).toBeVisible();
      await expect(overview(page)).toHaveCount(0);
      expect(downloads).toBe(0);
      await page.unroute("**/api/auth/sign-in/social");

      await page.route("**/api/auth/sign-in/social", (route) => {
        expect(route.request().method()).toBe("POST");
        googleRequests += 1;
        session = "active";
        return route.fulfill({ json: { url: server.origin + "/login/" } });
      });
      await google(page).click();
      await expect(page).toHaveURL(/\/today\/$/);
      await expect(page.getByText("Preparing your workspace…")).toBeVisible();
      await expect.poll(() => downloads).toBe(1);
      await expect(overview(page)).toHaveCount(0);
      await expect(page.locator("html")).not.toHaveAttribute("data-financial-mounted", "true");
      await page.reload();
      await expect.poll(() => downloads).toBe(2);
      await expect(overview(page)).toHaveCount(0);
      await expect(page.locator("html")).not.toHaveAttribute("data-financial-mounted", "true");
      waitingForWorkspace.release();
      await expect(overview(page)).toBeVisible();
      expect(googleRequests).toBe(1);

      await page.goto(server.origin + "/login/");
      await expect(page).toHaveURL(/\/today\/$/);
      await expect(overview(page)).toBeVisible();
      expect(downloads).toBe(2);
      await expect(page.locator("html")).not.toHaveAttribute("data-login-mounted", "true");

      session = "expired";
      const expired = await page.context().newPage();
      expired.on("pageerror", (error) => hydrationErrors.push(error.message));
      await expired.goto(server.origin + "/accounts/");
      await expect(expired).toHaveURL(/\/login\/$/);
      await expect(google(expired)).toBeVisible();
      await expect(accounts(expired)).toHaveCount(0);
      await expect(expired.locator("html")).not.toHaveAttribute("data-financial-mounted", "true");
      expect(downloads).toBe(2);
      expect(hydrationErrors).toEqual([]);
    } finally {
      waitingForSession.release();
      waitingForWorkspace.release();
      await server.close();
    }
  });
});

test("guest startup with a service worker preserves authorized offline access and locks expired or signed-out access", async ({
  page,
  context,
}, info) => {
  test.skip(!cloudExport || !postgresBin, "Requires a cloud export and local PostgreSQL.");
  const server = await serveCr3Export(cloudExport!);
  let database: Awaited<ReturnType<typeof startCr3Database>> | undefined;
  try {
    database = await startCr3Database(info.outputPath("db"), postgresBin!, server.origin);
    server.installApi(database.api);

    await page.goto(server.origin + "/login/");
    await waitForServiceWorker(page);
    await expect(guest(page)).toBeVisible();
    await guest(page).click();
    await expect(page).toHaveURL(/\/today\/$/);
    await expect(overview(page)).toBeVisible();
    await page.goto(server.origin + "/accounts/");
    await expect(accounts(page)).toBeVisible();

    server.setOffline(true);
    await context.setOffline(true);
    expect((await page.reload())?.ok()).toBe(true);
    await expect(accounts(page)).toBeVisible();
    expect(
      await page.evaluate(() => [navigator.onLine, navigator.serviceWorker.controller?.state]),
    ).toEqual([false, "activated"]);

    await page.evaluate(() => {
      const key = "panam.cloud.offline-owner";
      const saved = localStorage.getItem(key);
      if (!saved) throw new Error("Expected a verified offline authorization.");
      localStorage.setItem(
        key,
        JSON.stringify({ ...JSON.parse(saved), expiresAt: Date.now() - 1 }),
      );
    });
    await page.reload();
    await expect(
      page
        .getByRole("alert")
        .filter({ hasText: "Connect to the internet to verify your session." }),
    ).toBeVisible();
    await expect(accounts(page)).toHaveCount(0);

    server.setOffline(false);
    await context.setOffline(false);
    await expect(accounts(page)).toBeVisible();
    const other = await context.newPage();
    await other.goto(server.origin + "/accounts/");
    await expect(accounts(other)).toBeVisible();

    await page.goto(server.origin + "/profile/");
    await page.getByRole("button", { name: "Sign out", exact: true }).click();
    await expect(page).toHaveURL(/\/login\/$/);
    await expect(google(page)).toBeVisible();
    await expect(other).toHaveURL(/\/login\/$/);
    await expect(accounts(other)).toHaveCount(0);
    expect((await page.request.get(server.origin + "/api/session")).status()).toBe(401);
  } finally {
    try {
      await server.close();
    } finally {
      await database?.stop();
    }
  }
});

test("default local export still opens an existing local profile without cloud requests", async ({
  page,
}) => {
  test.skip(!localExport, "Requires a default local static export.");
  const server = await serveCr3Export(localExport!);
  try {
    const apiRequests: string[] = [];
    page.on("request", (request) => {
      const pathname = new URL(request.url()).pathname;
      if (pathname.startsWith("/api/")) apiRequests.push(pathname);
    });
    await page.goto(server.origin + "/");
    await expect(page).toHaveURL(/\/login\/$/);
    await finishLocalOnboarding(page);
    await page.goto(server.origin + "/accounts/");
    await expect(accounts(page)).toBeVisible();
    await page.reload();
    await expect(accounts(page)).toBeVisible();
    expect(apiRequests).toEqual([]);
  } finally {
    await server.close();
  }
});
