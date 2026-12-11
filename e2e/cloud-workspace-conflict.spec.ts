import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";

import { serveCr3Export, startCr3Database } from "../e2e-pw/cr3-server";
import { workspaceText, type Workspace } from "../src/data/cloud/workspace";

async function harness(page: Page) {
  if (await page.evaluate(() => Boolean(window.PanamBench))) return;
  await page.addScriptTag({
    type: "module",
    content: await readFile("e2e-pw/harness-dist/persistence-harness.mjs", "utf8"),
  });
  await page.waitForFunction(() => Boolean(window.PanamBench));
}

async function readLedger(page: Page, name: string) {
  await harness(page);
  return page.evaluate(async (name) => {
    const repo = window.PanamBench!;
    const db = await repo.open(name);
    try {
      return await repo.captureWorkspace(repo.unitOfWorkFor(db).ctx);
    } finally {
      db.close();
    }
  }, name);
}

async function seedLedger(page: Page, name: string, label: string) {
  await harness(page);
  return page.evaluate(
    async ({ name, label }) => {
      const repo = window.PanamBench!;
      const db = await repo.open(name);
      try {
        const unit = repo.unitOfWorkFor(db);
        const bank = await repo.seedBank(db, label + " bank", 100_000);
        const wallet = await unit.accounts.create({
          name: label + " wallet",
          type: "wallet",
          balanceMinor: 0,
        });
        const category = await unit.categories.create({
          name: "Travel",
          icon: "Plane",
          isPreset: false,
          colorIndex: 0,
        });
        const transfer = await unit.transactions.create({
          accountId: bank,
          toAccountId: wallet.id,
          amountMinor: 12_345,
          type: "selfTransfer",
          occurredAt: Date.UTC(2026, 0, 1),
          localDate: "2026-01-01",
          note: label + " linked transfer",
          categoryId: category.id,
          isSplit: false,
          isLendingRepayment: false,
          isCardPaymentSettlement: false,
        });
        return { bank, wallet: wallet.id, category: category.id, transfer: transfer.id };
      } finally {
        db.close();
      }
    },
    { name, label },
  );
}

test.use({ serviceWorkers: "block" });

test("chooses between independent histories without publishing, replacing or exposing the wrong workspace", async ({
  page,
}, info) => {
  const bin = process.env.PANAM_CL6_PG_BIN;
  test.skip(!bin, "Requires disposable PostgreSQL and a cloud-enabled export in out/.");
  const server = await serveCr3Export("out");
  let pg: Awaited<ReturnType<typeof startCr3Database>> | undefined;
  let watchWrites = false;
  const writes: string[] = [];
  try {
    pg = await startCr3Database(info.outputPath("db"), bin!, server.origin);
    const api = pg.api;
    server.installApi({
      ...api,
      async fetch(request) {
        const path = new URL(request.url).pathname;
        if (watchWrites && request.method !== "GET" && /^\/api\/(workspace|sync)\b/.test(path))
          writes.push(path);
        return api.fetch(request);
      },
    });

    await page.goto(server.origin + "/offline.html");
    const localIds = await seedLedger(page, "panam", "Original");
    const cloudIds = await seedLedger(page, "panam-cl6-fixture", "Authoritative");
    const original = await readLedger(page, "panam");
    const cloud = await readLedger(page, "panam-cl6-fixture");
    expect(localIds.bank).not.toBe(cloudIds.bank);

    const signIn = async () => {
      expect(
        (
          await page.request.post(server.origin + "/api/auth/sign-in/anonymous", {
            headers: { origin: server.origin },
          })
        ).status(),
      ).toBe(204);
      const response = await page.request.get(server.origin + "/api/session");
      expect(response.ok()).toBe(true);
      return ((await response.json()) as { ownerId: string }).ownerId;
    };
    const owner = await signIn();
    expect(
      (
        await page.request.post(server.origin + "/api/workspace", {
          headers: { origin: server.origin, "x-panam-workspace-owner": owner },
          data: cloud,
        })
      ).ok(),
    ).toBe(true);
    watchWrites = true;

    const dashboard = page.getByRole("heading", { name: "Accounts", level: 1, exact: true });
    const review = page.getByRole("heading", { name: "Choose a workspace" });
    const summary = (name: string) => page.getByRole("region", { name, exact: true });
    const choice = (name: string) => page.getByRole("button", { name, exact: true });
    const backupPanel = page.locator("#cloud-workspace");
    const reviewFromBackup = async () => {
      await page.goto(server.origin + "/backup/");
      await backupPanel.getByRole("button", { name: "Open cloud copy" }).click();
      await expect(review).toBeVisible();
    };

    await page.route(
      "**/api/workspace/status",
      (route) =>
        route.fulfill({
          status: 503,
          json: { error: "Cloud lookup interrupted." },
        }),
      { times: 1 },
    );
    await page.goto(server.origin + "/accounts/");
    await expect(
      page.getByRole("alert").filter({ hasText: "verify cloud workspace availability" }),
    ).toBeVisible();
    await expect(dashboard).toHaveCount(0);
    await expect(choice("Review migration")).toHaveCount(0);
    await choice("Try again").click();
    await expect(review).toBeVisible();
    await expect(dashboard).toHaveCount(0);
    await expect(summary("Original local workspace").getByText("₹1,000.00")).toBeVisible();
    await expect(summary("Cloud workspace").getByText("₹1,000.00")).toBeVisible();
    await expect(summary("Original local workspace").getByText("Transactions")).toBeVisible();
    await expect(summary("Cloud workspace").getByText("Transactions")).toBeVisible();

    const downloadEvent = page.waitForEvent("download");
    await choice("Export original local workspace").click();
    const download = await downloadEvent;
    expect(download.suggestedFilename()).toMatch(/^panam-original-v2-/);
    const backup = JSON.parse(await readFile((await download.path())!, "utf8"));
    expect(backup.accounts).toEqual(original.backup.accounts);
    expect(backup.transactions).toEqual(original.backup.transactions);
    expect(backup).not.toHaveProperty("secrets");
    await expect(review).toBeVisible();

    await choice("Cancel").click();
    await expect(page.getByRole("heading", { name: "Workspace choice canceled" })).toBeVisible();
    await expect(dashboard).toHaveCount(0);
    expect(writes).toEqual([]);
    expect(workspaceText(await readLedger(page, "panam"))).toBe(workspaceText(original));
    await choice("Review workspaces").click();
    await choice("Review original local workspace").click();
    await expect(dashboard).toBeVisible();
    await expect(page.getByText("Viewing original local workspace", { exact: true })).toBeVisible();
    await expect(page.getByText("Original bank", { exact: true })).toBeVisible();
    await expect(page.getByText("Authoritative bank", { exact: true })).toHaveCount(0);

    await reviewFromBackup();
    await choice("Cancel").click();
    await expect(page.getByText("Viewing original local workspace", { exact: true })).toBeVisible();

    await reviewFromBackup();
    await harness(page);
    await page.evaluate(async () => {
      const repo = window.PanamBench!;
      const db = await repo.open("panam");
      try {
        await repo.unitOfWorkFor(db).settings.update({ salaryDay: 23 });
      } finally {
        db.close();
      }
    });
    await choice("Continue with cloud workspace").click();
    await expect(page.getByRole("alert").filter({ hasText: "A workspace changed" })).toBeVisible();
    await expect(choice("Continue with cloud workspace")).toBeDisabled();
    await choice("Refresh workspace summaries").click();
    await expect(review).toBeVisible();
    await choice("Continue with cloud workspace").click();
    await expect(page.getByText("Viewing cloud workspace", { exact: true })).toBeVisible();

    await page.goto(server.origin + "/accounts/");
    await expect(page.getByText("Authoritative bank", { exact: true })).toBeVisible();
    await expect(page.getByText("Original bank", { exact: true })).toHaveCount(0);
    const installed = await readLedger(page, `panam-cloud-${owner}`);
    expect(workspaceText(installed)).toBe(workspaceText(cloud));
    expect(installed.backup.accounts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: cloudIds.bank, balanceMinor: 87_655 }),
        expect.objectContaining({ id: cloudIds.wallet, balanceMinor: 12_345 }),
      ]),
    );
    expect(installed.backup.transactions).toMatchObject([
      {
        id: cloudIds.transfer,
        amountMinor: 12_345,
        accountId: cloudIds.bank,
        toAccountId: cloudIds.wallet,
        categoryId: cloudIds.category,
      },
    ]);
    const local = await readLedger(page, "panam");
    expect(local.backup.accounts).toEqual(original.backup.accounts);
    expect(local.backup.transactions).toEqual(original.backup.transactions);
    expect(local.backup.settings.salaryDay).toBe(23);
    const remote = (await (await page.request.get(server.origin + "/api/workspace")).json()) as {
      workspace: Workspace;
      checkpoint: { revision: number };
    };
    expect(workspaceText(remote.workspace)).toBe(workspaceText(cloud));
    expect(remote.checkpoint.revision).toBe(0);
    expect(writes).toEqual([]);

    await page.goto(server.origin + "/backup/");
    await choice("Return to original workspace").click();
    await expect(page.getByText("Viewing original local workspace", { exact: true })).toBeVisible();
    await page.reload();
    await expect(page.getByText("Viewing original local workspace", { exact: true })).toBeVisible();

    await reviewFromBackup();
    let releaseSelection!: () => void;
    const waitForRelease = new Promise<void>((resolve) => {
      releaseSelection = resolve;
    });
    let requestStarted!: () => void;
    const waiting = new Promise<void>((resolve) => {
      requestStarted = resolve;
    });
    await page.route(
      "**/api/workspace",
      async (route) => {
        requestStarted();
        await waitForRelease;
        await route.continue().catch(() => {});
      },
      { times: 1 },
    );
    await choice("Continue with cloud workspace").click();
    await waiting;
    try {
      expect(
        (
          await page.request.post(server.origin + "/api/auth/sign-out", {
            headers: { origin: server.origin },
          })
        ).ok(),
      ).toBe(true);
      await page.evaluate(() => window.dispatchEvent(new Event("panam-cloud-session-invalid")));
    } finally {
      releaseSelection();
    }
    await expect(page).toHaveURL(/\/login\/$/);
    await expect(review).toHaveCount(0);

    const secondOwner = await signIn();
    expect(secondOwner).not.toBe(owner);
    watchWrites = false; // A new owner can bootstrap defaults under the existing CL3 rules.
    await page.goto(server.origin + "/accounts/");
    await expect(dashboard).toBeVisible();
    await expect(page.getByText("Original bank", { exact: true })).toHaveCount(0);
    await expect(page.getByText("Authoritative bank", { exact: true })).toHaveCount(0);
    expect(workspaceText(await readLedger(page, "panam"))).toBe(workspaceText(local));
    expect(workspaceText(await readLedger(page, `panam-cloud-${owner}`))).toBe(
      workspaceText(cloud),
    );
    expect(writes).toEqual([]);
  } finally {
    try {
      await server.close();
    } finally {
      await pg?.stop();
    }
  }
});
