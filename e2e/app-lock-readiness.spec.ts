import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";

import { workspaceText, type Workspace } from "../src/data/cloud/workspace";

const ownerA = "7fdc3dce-82f2-4810-9911-4cf2470836b8";
const ownerB = "e82f885c-5865-49c0-93a4-5b83c2719aa2";
const epochA = "e11f52ad-8686-4d86-8ce4-02b9726e972a";
const epochB = "a97321e6-0b81-4b1a-87a5-e7c74654c118";
const passphrase = "synthetic-browser-passphrase";
const cloudPassphrase = "synthetic-cloud-passphrase";
const lockEvent = "panam.cloud.signed-out";

test.use({ serviceWorkers: "block" });
test.skip(
  process.env.NEXT_PUBLIC_PANAM_AL1_READINESS !== "true",
  "Requires the AL1 local verification export.",
);

async function loadHarness(page: Page) {
  await page.goto("/offline.html");
  await page.addScriptTag({
    type: "module",
    content: await readFile("e2e-pw/harness-dist/persistence-harness.mjs", "utf8"),
  });
  await page.waitForFunction(() => Boolean(window.PanamBench));
}

async function seed(page: Page, databaseName: string, label: string, protect = false) {
  return page.evaluate(
    async ({ databaseName, label, protect, passphrase }) => {
      const repo = window.PanamBench!;
      const db = await repo.open(databaseName);
      try {
        const unit = repo.unitOfWorkFor(db);
        await repo.seedBank(db, label, 123_456);
        await unit.settings.update({ onboardingCompleted: true, autoLockMinutes: 0 });
        if (protect) await repo.setAppLockPassphrase(unit.ctx, passphrase);
        return await repo.captureWorkspace(unit.ctx);
      } finally {
        db.close();
      }
    },
    { databaseName, label, protect, passphrase },
  );
}

async function mockSessionAndWorkspace(context: BrowserContext, a: Workspace, b = a) {
  const workspaces = new Map([
    [ownerA, { workspace: a, epoch: epochA }],
    [ownerB, { workspace: b, epoch: epochB }],
  ]);
  let owner = ownerA;
  let offline = false;
  const expiresAt = Date.now() + 60 * 60 * 1000;
  await context.route("**/api/**", async (route) => {
    if (offline) return route.abort("internetdisconnected");
    const { workspace, epoch } = workspaces.get(owner)!;
    const path = new URL(route.request().url()).pathname;
    const digest = createHash("sha256").update(workspaceText(workspace)).digest("hex");
    if (path === "/api/session")
      return route.fulfill({ json: { ownerId: owner, guest: true, expiresAt } });
    if (path === "/api/workspace/status")
      return route.fulfill({ json: { ownerId: owner, committed: { id: epoch, digest } } });
    if (path === "/api/workspace")
      return route.fulfill({
        json: { ownerId: owner, id: epoch, digest, workspace, checkpoint: { epoch, revision: 0 } },
      });
    if (path === "/api/sync/pull")
      return route.fulfill({ json: { epoch, commits: [], more: false } });
    await route.fulfill({ status: 404 });
  });
  return {
    switchTo: (next: string) => {
      owner = next;
    },
    setOffline: (value: boolean) => {
      offline = value;
    },
  };
}

function accounts(page: Page) {
  return page.getByRole("heading", { level: 1, name: "Accounts", exact: true });
}

async function unlock(page: Page, value = passphrase) {
  await page.getByLabel("App lock passphrase").fill(value);
  await page.getByRole("button", { name: "Unlock with passphrase" }).click();
}

test("protects direct routes after reload, offline cold launch and cross-tab A → B → A changes", async ({
  context,
  page,
}) => {
  await loadHarness(page);
  const a = await seed(page, "fixture-al1-a", "AL1 owner A bank");
  const b = await seed(page, "fixture-al1-b", "AL1 owner B bank");
  const api = await mockSessionAndWorkspace(context, a, b);
  await page.goto("/accounts/");
  await expect(accounts(page)).toBeVisible();
  await expect(page.getByText("AL1 owner A bank", { exact: true })).toBeVisible();

  await page.goto("/settings/#security");
  await page.getByLabel("New local passphrase").fill(passphrase);
  await page.getByRole("button", { name: "Set passphrase and enable lock" }).click();
  await expect(page.getByRole("heading", { name: "Panam is locked" })).toBeVisible();
  await unlock(page);
  await expect(page.getByRole("button", { name: "Disable local application lock" })).toBeVisible();

  const ledger = page.getByText("AL1 owner A bank", { exact: true });
  await page.goto("/accounts/");
  await expect(page.getByRole("heading", { name: "Panam is locked" })).toBeVisible();
  await expect(accounts(page)).toHaveCount(0);
  await expect(ledger).toHaveCount(0);
  await unlock(page);
  await expect(ledger).toBeVisible();

  // Supply the exported shell locally and cut off session and sync transport.
  api.setOffline(true);
  await page.reload();
  await expect(page.getByRole("heading", { name: "Panam is locked" })).toBeVisible();
  await expect(ledger).toHaveCount(0);
  await unlock(page);
  await expect(ledger).toBeVisible();
  api.setOffline(false);

  const otherTab = await context.newPage();
  await otherTab.goto("/offline.html");
  async function switchOwner(owner: string) {
    api.switchTo(owner);
    await otherTab.evaluate(
      (key) => localStorage.setItem(key, "locked:synthetic-switch"),
      lockEvent,
    );
    await expect(accounts(page)).toHaveCount(0);
    await expect(page).toHaveURL(/\/login\/$/);
    await otherTab.evaluate((key) => localStorage.removeItem(key), lockEvent);
    await page.goto("/accounts/");
  }
  await switchOwner(ownerB);
  await expect(page.getByText("AL1 owner B bank", { exact: true })).toBeVisible();
  await expect(ledger).toHaveCount(0);
  await switchOwner(ownerA);
  await expect(page.getByRole("heading", { name: "Panam is locked" })).toBeVisible();
  await expect(ledger).toHaveCount(0);
  await unlock(page);
  await expect(ledger).toBeVisible();
});

test("holds CL6 summaries and original export behind the legacy passphrase", async ({
  context,
  page,
}) => {
  await loadHarness(page);
  const original = await seed(page, "panam", "AL1 original bank", true);
  const remote = await seed(page, "fixture-al1-cloud", "AL1 cloud bank");
  await page.evaluate(
    async ({ ownerA, epochA, remoteText, digest, cloudPassphrase }) => {
      const repo = window.PanamBench!;
      await repo.hydrateWorkspace(ownerA, JSON.parse(remoteText) as Workspace, digest, {
        epoch: epochA,
        revision: 0,
      });
      const db = await repo.open(`panam-cloud-${ownerA}`);
      try {
        await repo.setAppLockPassphrase(repo.unitOfWorkFor(db).ctx, cloudPassphrase);
      } finally {
        db.close();
      }
    },
    {
      ownerA,
      epochA,
      remoteText: workspaceText(remote),
      cloudPassphrase,
      digest: createHash("sha256").update(workspaceText(remote)).digest("hex"),
    },
  );
  await mockSessionAndWorkspace(context, remote);
  await page.goto("/accounts/");
  const review = page.getByRole("heading", { name: "Choose a workspace" });
  const exportButton = page.getByRole("button", { name: "Export original local workspace" });
  await expect(page.getByRole("heading", { name: "Panam is locked" })).toBeVisible();
  await expect(review).toHaveCount(0);
  await expect(exportButton).toHaveCount(0);
  await expect(accounts(page)).toHaveCount(0);

  await unlock(page, "synthetic-incorrect");
  await expect(page.getByRole("alert").filter({ hasText: "Incorrect passphrase" })).toBeVisible();
  await expect(exportButton).toHaveCount(0);
  await unlock(page);
  await expect(page.getByLabel("App lock passphrase")).toHaveValue("");
  await expect(review).toHaveCount(0);
  await expect(exportButton).toHaveCount(0);
  await unlock(page, cloudPassphrase);
  await expect(review).toBeVisible();
  for (const label of ["Original local workspace", "Cloud workspace"])
    await expect(page.getByRole("region", { name: label }).getByText("₹1,234.56")).toBeVisible();

  const download = page.waitForEvent("download");
  await exportButton.click();
  const file = await readFile((await (await download).path())!, "utf8");
  expect(JSON.parse(file).accounts).toEqual(original.backup.accounts);
  expect(file).not.toContain("local.appLockEnrollment");
  expect(file).not.toContain(passphrase);
  await page.getByRole("button", { name: "Continue with cloud workspace" }).click();
  await expect(page.getByRole("heading", { name: "Panam is locked" })).toBeVisible();
  await expect(accounts(page)).toHaveCount(0);
  await unlock(page, cloudPassphrase);
  await expect(page.getByText("AL1 cloud bank", { exact: true })).toBeVisible();
  await expect(page.getByText("AL1 original bank", { exact: true })).toHaveCount(0);
});

test("blocks an ambiguous legacy workspace even with a platform authenticator available", async ({
  context,
  page,
}) => {
  await loadHarness(page);
  await seed(page, "panam", "AL1 ambiguous original bank");
  const remote = await seed(page, "fixture-al1-remote", "AL1 remote bank");
  await mockSessionAndWorkspace(context, remote);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "credentials", {
      value: {
        get() {
          sessionStorage.setItem("al1-synthetic-assertion-requested", "true");
          return Promise.resolve({ id: "synthetic-unbound-platform-credential" });
        },
      },
    });
  });
  await page.goto("/accounts/");
  await expect(
    page.getByRole("alert").filter({ hasText: "previous local enrollment" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: /authenticator|export/i })).toHaveCount(0);
  await expect(accounts(page)).toHaveCount(0);
  expect(
    await page.evaluate(() => sessionStorage.getItem("al1-synthetic-assertion-requested")),
  ).toBeNull();
});
