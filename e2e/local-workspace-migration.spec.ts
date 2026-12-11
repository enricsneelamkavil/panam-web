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

async function readWorkspace(page: Page, name: string) {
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

test.use({ serviceWorkers: "block" });

test("reviews and explicitly migrates the original ledger, safely resumes a lost reply and preserves both copies", async ({
  page,
}, info) => {
  const bin = process.env.PANAM_CL5_PG_BIN;
  test.skip(!bin, "Requires disposable PostgreSQL and a cloud-enabled export.");
  const server = await serveCr3Export("out");
  let pg: Awaited<ReturnType<typeof startCr3Database>> | undefined;
  let publishRequests = 0;
  let startRequests = 0;
  try {
    pg = await startCr3Database(info.outputPath("db"), bin!, server.origin);
    const api = pg.api;
    server.installApi({
      ...api,
      async fetch(request) {
        const path = new URL(request.url).pathname;
        if (path === "/api/workspace/migration/start") startRequests += 1;
        const response = await api.fetch(request);
        if (path.endsWith("/publish") && ++publishRequests === 1 && response.ok) {
          return Response.json(
            { error: "The publication acknowledgement was interrupted." },
            { status: 503 },
          );
        }
        return response;
      },
    });

    await page.goto(server.origin + "/offline.html");
    await harness(page);
    const ids = await page.evaluate(async () => {
      const repo = window.PanamBench!;
      const db = await repo.open("panam");
      try {
        const uow = repo.unitOfWorkFor(db);
        const bank = await repo.seedBank(db, "Migration bank", 100_000);
        const wallet = await uow.accounts.create({
          name: "Migration wallet",
          type: "wallet",
          balanceMinor: 0,
        });
        const card = await uow.accounts.create({
          name: "Migration card",
          type: "creditCard",
          balanceMinor: 15_000,
        });
        const category = await uow.categories.create({
          name: "Local travel",
          icon: "Plane",
          isPreset: false,
          colorIndex: 0,
        });
        const occurredAt = Date.UTC(2026, 0, 1);
        const linked = await uow.transactions.create({
          accountId: bank,
          toAccountId: wallet.id,
          type: "selfTransfer",
          amountMinor: 12_345,
          note: "Local linked transfer",
          occurredAt,
          localDate: "2026-01-01",
          categoryId: category.id,
          isSplit: false,
          isLendingRepayment: false,
          isCardPaymentSettlement: false,
        });
        const adjustment = await uow.transactions.create({
          accountId: bank,
          type: "adjustment",
          amountMinor: -55,
          note: "Local signed adjustment",
          occurredAt,
          localDate: "2026-01-01",
          isSplit: false,
          isLendingRepayment: false,
          isCardPaymentSettlement: false,
        });
        return {
          bank,
          wallet: wallet.id,
          card: card.id,
          linked: linked.id,
          adjustment: adjustment.id,
          category: category.id,
        };
      } finally {
        db.close();
      }
    });

    await page.goto(server.origin + "/login/");
    await page.getByRole("button", { name: "Continue as guest" }).click();
    await page.getByRole("button", { name: "Use this device’s workspace" }).click();
    const offer = page.getByRole("complementary", { name: "Cloud migration" });
    await expect(offer).toBeVisible();
    await offer.getByRole("link", { name: "Review migration" }).click();
    await expect(page).toHaveURL(/\/backup\/#cloud-workspace$/);
    const panel = page.locator("#cloud-workspace");
    const review = async () => {
      await panel.getByRole("button", { name: "Review migration" }).click();
      await expect(panel.getByRole("heading", { name: "Review local workspace" })).toBeVisible();
    };
    const confirm = () => panel.getByRole("button", { name: "Confirm migration" }).click();

    await review();
    await expect(panel.getByText("Net worth", { exact: true })).toBeVisible();
    await expect(panel.getByText("₹849.45", { exact: true })).toBeVisible();
    await expect(panel.getByText("₹150.00", { exact: true })).toBeVisible();
    await panel.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(panel.getByText(/Migration canceled/)).toBeVisible();
    expect(startRequests).toBe(0);
    expect((await page.request.get(server.origin + "/api/workspace")).status()).toBe(404);

    await review();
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
    await confirm();
    await expect(
      panel.getByRole("alert").filter({ hasText: "Local records changed" }),
    ).toBeVisible();
    expect(startRequests).toBe(0);
    await panel.getByRole("button", { name: "Cancel", exact: true }).click();

    const original = await readWorkspace(page, "panam");
    await review();
    await confirm();
    await expect(
      panel.getByRole("alert").filter({ hasText: "publication acknowledgement was interrupted" }),
    ).toBeVisible();
    await confirm();
    await expect(panel.getByText(/Cloud workspace saved and verified/)).toBeVisible();
    expect(startRequests).toBe(1);
    expect(publishRequests).toBe(1);

    const response = await page.request.get(server.origin + "/api/workspace");
    expect(response.ok()).toBe(true);
    const { ownerId, workspace, checkpoint } = (await response.json()) as {
      ownerId: string;
      workspace: Workspace;
      checkpoint: { revision: number };
    };
    expect(checkpoint.revision).toBe(0);
    expect(workspaceText(workspace)).toBe(workspaceText(original));
    expect(workspace.backup.accounts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: ids.bank, balanceMinor: 87_600 }),
        expect.objectContaining({ id: ids.wallet, balanceMinor: 12_345 }),
        expect.objectContaining({ id: ids.card, balanceMinor: 15_000 }),
      ]),
    );
    expect(workspace.backup.transactions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: ids.linked,
          accountId: ids.bank,
          toAccountId: ids.wallet,
          amountMinor: 12_345,
          categoryId: ids.category,
        }),
        expect.objectContaining({ id: ids.adjustment, amountMinor: -55 }),
      ]),
    );
    expect(workspaceText(await readWorkspace(page, `panam-cloud-${ownerId}`))).toBe(
      workspaceText(original),
    );
    expect(workspaceText(await readWorkspace(page, "panam"))).toBe(workspaceText(original));

    const openCloud = panel.getByRole("button", { name: "Open cloud copy" });
    await openCloud.click();
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(openCloud).toBeVisible();
    expect(workspaceText(await readWorkspace(page, "panam"))).toBe(workspaceText(original));
    await openCloud.click();
    await page.getByRole("button", { name: "Continue with cloud workspace" }).click();
    await expect(panel.getByRole("button", { name: "Return to original workspace" })).toBeVisible();
    await panel.getByRole("button", { name: "Return to original workspace" }).click();
    await expect(panel.getByRole("button", { name: "Open cloud copy" })).toBeVisible();
    await expect(panel.getByRole("button", { name: "Review migration" })).toHaveCount(0);
    expect(workspaceText(await readWorkspace(page, "panam"))).toBe(workspaceText(original));
  } finally {
    try {
      await server.close();
    } finally {
      await pg?.stop();
    }
  }
});
