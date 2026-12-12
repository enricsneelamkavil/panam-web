import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";

import { workspaceText, type Workspace } from "../src/data/cloud/workspace";
import { completeOnboarding, waitForServiceWorker } from "./helpers";

const ownerA = "7fdc3dce-82f2-4810-9911-4cf2470836b8";
const ownerB = "e82f885c-5865-49c0-93a4-5b83c2719aa2";
const epochA = "e11f52ad-8686-4d86-8ce4-02b9726e972a";
const epochB = "a97321e6-0b81-4b1a-87a5-e7c74654c118";
const passphrase = "synthetic-browser-passphrase";
const cloudPassphrase = "synthetic-cloud-passphrase";

// serviceWorkers is intentionally NOT blocked here: this spec exercises actual
// SW control. Each test asserts navigator.serviceWorker.controller is active.
test.use({ baseURL: `http://localhost:${process.env.PANAM_E2E_PORT ?? 3100}` });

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
        if (protect) await repo.seedLegacyAppLockPassphrase(unit.ctx, passphrase);
        return await repo.captureWorkspace(unit.ctx);
      } finally {
        db.close();
      }
    },
    { databaseName, label, protect, passphrase },
  );
}

function accounts(page: Page) {
  return page.getByRole("heading", { level: 1, name: "Accounts", exact: true });
}

async function unlock(page: Page, value = passphrase) {
  const textbox = page.getByLabel("App lock passphrase");
  await textbox.waitFor({ state: "visible" });
  await textbox.fill(value);
  const button = page.getByRole("button", { name: "Unlock with passphrase" });
  await expect(button).toBeEnabled({ timeout: 10_000 });
  await button.click();
}

async function configurePassphrase(page: Page) {
  await page.goto("/settings/#security");
  await page.getByLabel("New local passphrase").fill(passphrase);
  await page.getByRole("button", { name: "Set passphrase and enable lock" }).click();
  await expect(page.getByRole("heading", { name: "Panam is locked" })).toBeVisible();
}

async function mockSessionAndWorkspace(
  context: BrowserContext,
  a: Workspace,
  b = a,
  startsAsGuest = true,
) {
  let guest = startsAsGuest;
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
    const digest = createHash("sha256").update(workspaceText(workspace)).digest("hex");
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/session")
      return route.fulfill({
        json: { ownerId: owner, guest, expiresAt, appLockRecoveryEligible: !startsAsGuest },
      });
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
    linkGuest: () => {
      guest = false;
    },
    setOffline: (value: boolean) => {
      offline = value;
    },
  };
}

test.describe("SW-controlled app-lock evidence", () => {
  test("navigator.serviceWorker.controller is active on the served static export", async ({
    page,
  }) => {
    await page.goto("/today/");
    await waitForServiceWorker(page);
    const controlled = await page.evaluate(
      () => {
        const controller = navigator.serviceWorker?.controller;
        return controller ? controller.state === "activated" : false;
      },
    );
    expect(controlled).toBe(true);
  });

  test("fresh local-only installation enrolls passphrase and unlocks under SW control", async ({
    page,
  }) => {
    test.skip(process.env.NEXT_PUBLIC_PANAM_CLOUD_AUTH === "true", "Uses the standard local export.");
    await page.goto("/accounts/");
    await completeOnboarding(page);
    await waitForServiceWorker(page);
    await configurePassphrase(page);
    await expect(page.getByRole("button", { name: "Recover app lock with Google" })).toHaveCount(
      0,
    );
    await unlock(page);
    await expect(page.getByRole("button", { name: "Disable local application lock" })).toBeVisible();
    await page.goto("/accounts/");
    await expect(accounts(page)).toHaveCount(0);
    await unlock(page);
    await expect(accounts(page)).toBeVisible();
  });

  test("legacy readable passphrase migration under SW control", async ({ page }) => {
    test.skip(process.env.NEXT_PUBLIC_PANAM_CLOUD_AUTH === "true", "Uses the standard local export.");
    await loadHarness(page);
    await page.evaluate(async (passphrase) => {
      const repo = window.PanamBench!;
      const db = await repo.open("panam");
      try {
        const unit = repo.unitOfWorkFor(db);
        await repo.seedBank(db, "Local migration fixture", 123_456);
        await unit.settings.update({ onboardingCompleted: true, autoLockMinutes: 0 });
        await repo.seedLegacyAppLockPassphrase(unit.ctx, passphrase);
      } finally {
        db.close();
      }
    }, passphrase);
    await page.goto("/accounts/");
    await expect(accounts(page)).toHaveCount(0);
    await waitForServiceWorker(page);
    await unlock(page);
    await expect(accounts(page)).toBeVisible();
  });

  test("cold launch and reload while locked under SW control", async ({ page }) => {
    test.skip(process.env.NEXT_PUBLIC_PANAM_CLOUD_AUTH === "true", "Uses the standard local export.");
    await loadHarness(page);
    await page.evaluate(async (passphrase) => {
      const repo = window.PanamBench!;
      const db = await repo.open("panam");
      try {
        const unit = repo.unitOfWorkFor(db);
        await repo.seedBank(db, "Reload fixture bank", 123_456);
        await unit.settings.update({ onboardingCompleted: true, autoLockMinutes: 0 });
        await repo.seedLegacyAppLockPassphrase(unit.ctx, passphrase);
      } finally {
        db.close();
      }
    }, passphrase);
    await page.goto("/accounts/");
    await expect(page.getByRole("heading", { name: "Panam is locked" })).toBeVisible();
    await waitForServiceWorker(page);
    await page.reload();
    await expect(page.getByRole("heading", { name: "Panam is locked" })).toBeVisible();
    await unlock(page);
    await expect(page.getByText("Reload fixture bank", { exact: true })).toBeVisible();
  });

  test("CL6 financial summary and export protection behind passphrase under SW control", async ({
    page,
  }) => {
    test.skip(process.env.NEXT_PUBLIC_PANAM_CLOUD_AUTH === "true", "Uses the standard local export.");
    await loadHarness(page);
    await page.evaluate(async (passphrase) => {
      const repo = window.PanamBench!;
      const db = await repo.open("panam");
      try {
        const unit = repo.unitOfWorkFor(db);
        await repo.seedBank(db, "CL6 summary bank", 123_456);
        await unit.settings.update({ onboardingCompleted: true, autoLockMinutes: 0 });
        await repo.seedLegacyAppLockPassphrase(unit.ctx, passphrase);
      } finally {
        db.close();
      }
    }, passphrase);
    await page.goto("/accounts/");
    await waitForServiceWorker(page);
    await expect(page.getByRole("heading", { name: "Panam is locked" })).toBeVisible();
    // Locked: no financial content reachable.
    await expect(page.getByText("CL6 summary bank", { exact: true })).toHaveCount(0);
    await unlock(page);
    await expect(page.getByText("CL6 summary bank", { exact: true })).toBeVisible();
    expect(
      await page.evaluate(() => document.body.textContent!.includes("local.appLockEnrollment")),
    ).toBe(false);
  });

  test("passphrase fallback when no device enrollment under SW control", async ({ page }) => {
    test.skip(process.env.NEXT_PUBLIC_PANAM_CLOUD_AUTH === "true", "Uses the standard local export.");
    await loadHarness(page);
    await page.evaluate(async (passphrase) => {
      const repo = window.PanamBench!;
      const db = await repo.open("panam");
      try {
        const unit = repo.unitOfWorkFor(db);
        await repo.seedBank(db, "Passphrase fallback bank", 123_456);
        await unit.settings.update({ onboardingCompleted: true, autoLockMinutes: 0 });
        await repo.seedLegacyAppLockPassphrase(unit.ctx, passphrase);
      } finally {
        db.close();
      }
    }, passphrase);
    await page.goto("/accounts/");
    await expect(page.getByRole("heading", { name: "Panam is locked" })).toBeVisible();
    await waitForServiceWorker(page);
    await expect(page.getByRole("button", { name: "Unlock with device authentication" })).toHaveCount(
      0,
    );
    await unlock(page);
    await expect(page.getByText("Passphrase fallback bank", { exact: true })).toBeVisible();
  });

  test("ambiguous enrollment remains locked under SW control", async ({ page }) => {
    test.skip(process.env.NEXT_PUBLIC_PANAM_CLOUD_AUTH === "true", "Uses the standard local export.");
    await loadHarness(page);
    await seed(page, "panam", "AL1 ambiguous original bank");
    await page.evaluate(async () => {
      const db = await window.PanamBench!.open("panam");
      try {
        await db.meta.delete("local.appLockEnrollment");
      } finally {
        db.close();
      }
    });
    await page.goto("/accounts/");
    await expect(
      page.getByRole("alert").filter({ hasText: "Legacy device authentication cannot unlock it" }),
    ).toBeVisible();
    await waitForServiceWorker(page);
    await expect(page.getByRole("button", { name: /authenticator|export/i })).toHaveCount(0);
  });

  test("damaged enrollment remains locked under SW control", async ({ page }) => {
    test.skip(process.env.NEXT_PUBLIC_PANAM_CLOUD_AUTH === "true", "Uses the standard local export.");
    await loadHarness(page);
    await page.evaluate(async (passphrase) => {
      const repo = window.PanamBench!;
      const db = await repo.open("panam");
      try {
        const unit = repo.unitOfWorkFor(db);
        await repo.seedBank(db, "Damaged fixture bank", 123_456);
        await unit.settings.update({ onboardingCompleted: true, autoLockMinutes: 0 });
        await repo.seedLegacyAppLockPassphrase(unit.ctx, passphrase);
      } finally {
        db.close();
      }
    }, passphrase);
    await loadHarness(page);
    await page.evaluate(async () => {
      const repo = window.PanamBench!;
      const db = await repo.open("panam");
      try {
        const record = await db.secrets.where("kind").equals("appLock").first();
        if (!record) throw new Error("Missing synthetic lock record.");
        const ciphertext = record.ciphertext.slice(0);
        new Uint8Array(ciphertext).fill(0);
        await db.secrets.put({ ...record, ciphertext });
      } finally {
        db.close();
      }
    });
    await page.goto("/accounts/");
    await waitForServiceWorker(page);
    await expect(page.getByRole("heading", { name: "Workspace is locked" })).toBeVisible();
    await expect(
      page.getByRole("alert").filter({ hasText: "The saved passphrase record is damaged" }),
    ).toBeVisible();
    await expect(page.getByLabel("App lock passphrase")).toHaveCount(0);
  });

  test.describe("cloud export under SW control", () => {
    test.skip(process.env.NEXT_PUBLIC_PANAM_CLOUD_AUTH !== "true", "Uses the cloud-enabled export.");

    test("offline cold launch with valid cached-owner authorization unlocks offline", async ({
      context,
      page,
    }) => {
      await loadHarness(page);
      const remote = await seed(page, "fixture-al1-cloud", "AL1 cloud bank");
      await page.evaluate(
        async ({ ownerA, epochA, remoteText, digest }) => {
          const repo = window.PanamBench!;
          await repo.hydrateWorkspace(ownerA, JSON.parse(remoteText) as Workspace, digest, {
            epoch: epochA,
            revision: 0,
          });
        },
        { ownerA, epochA, remoteText: workspaceText(remote), digest: createHash("sha256").update(workspaceText(remote)).digest("hex") },
      );
      await page.evaluate(async ({ ownerId, passphrase }) => {
        const repo = window.PanamBench!;
        const db = await repo.open(`panam-cloud-${ownerId}`);
        try {
          await repo.seedLegacyAppLockPassphrase(repo.unitOfWorkFor(db).ctx, passphrase);
        } finally {
          db.close();
        }
      }, { ownerId: ownerA, passphrase: cloudPassphrase });
      await mockSessionAndWorkspace(context, remote);
      await page.goto("/accounts/");
      await expect(page.getByRole("heading", { name: "Panam is locked" })).toBeVisible();
      await waitForServiceWorker(page);
      await unlock(page, cloudPassphrase);
      await expect(page.getByText("AL1 cloud bank", { exact: true })).toBeVisible();

      // Cut the session/sync transport while keeping the cached workspace.
      await context.route("**/api/**", (route) => route.abort("internetdisconnected"));
      await page.reload();
      await expect(page.getByRole("heading", { name: "Panam is locked" })).toBeVisible();
      await unlock(page, cloudPassphrase);
      await expect(page.getByText("AL1 cloud bank", { exact: true })).toBeVisible();
    });
  });
});
