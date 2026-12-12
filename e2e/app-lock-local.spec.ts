import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { finishLocalOnboarding } from "./helpers";

const passphrase = "synthetic-browser-passphrase";

test.use({
  serviceWorkers: "block",
  baseURL: `http://localhost:${process.env.PANAM_E2E_PORT ?? 3100}`,
});
test.skip(process.env.NEXT_PUBLIC_PANAM_CLOUD_AUTH === "true", "Uses the standard local export.");

async function loadHarness(page: Page) {
  await page.goto("/offline.html");
  await page.addScriptTag({
    type: "module",
    content: await readFile("e2e-pw/harness-dist/persistence-harness.mjs", "utf8"),
  });
  await page.waitForFunction(() => Boolean(window.PanamBench));
}

function accounts(page: Page) {
  return page.getByRole("heading", { level: 1, name: "Accounts", exact: true });
}

async function unlock(page: Page) {
  await page.getByLabel("App lock passphrase").fill(passphrase);
  await page.getByRole("button", { name: "Unlock with passphrase" }).click();
}

async function configurePassphrase(page: Page) {
  await page.goto("/settings/#security");
  await page.getByLabel("New local passphrase").fill(passphrase);
  await page.getByRole("button", { name: "Set passphrase and enable lock" }).click();
  await expect(page.getByRole("heading", { name: "Panam is locked" })).toBeVisible();
}

test("a fresh local installation can enroll without Google", async ({ page }) => {
  await page.goto("/accounts/");
  await finishLocalOnboarding(page);
  await configurePassphrase(page);
  await expect(
    page.getByText("Forgotten-passphrase recovery is unavailable for this enrollment."),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Recover app lock with Google" })).toHaveCount(0);
  await unlock(page);
  await expect(page.getByRole("button", { name: "Disable local application lock" })).toBeVisible();
  await page.goto("/accounts/");
  await expect(accounts(page)).toHaveCount(0);
  await unlock(page);
  await expect(accounts(page)).toBeVisible();
});

test("a legacy local passphrase is adopted and permanent damage blocks the backup screen", async ({
  browserName,
  context,
  page,
}) => {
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
  await page.goto(browserName === "chromium" ? "/settings/#security" : "/accounts/");
  await expect(accounts(page)).toHaveCount(0);
  await unlock(page);
  if (browserName === "chromium") {
    const cdp = await context.newCDPSession(page);
    await cdp.send("WebAuthn.enable");
    await cdp.send("WebAuthn.addVirtualAuthenticator", {
      options: {
        protocol: "ctap2",
        transport: "internal",
        hasUserVerification: true,
        isUserVerified: true,
        automaticPresenceSimulation: true,
      },
    });
    await page.getByLabel("Current passphrase for device authentication").fill(passphrase);
    await page.getByRole("button", { name: "Set up device authentication" }).click();
    await expect(page.getByRole("button", { name: "Replace device authentication" })).toBeVisible();
    await page.goto("/accounts/");
    await expect(accounts(page)).toHaveCount(0);
    await page.getByRole("button", { name: "Unlock with device authentication" }).click();
  }
  await expect(page.getByText("Local migration fixture", { exact: true })).toBeVisible();
  await loadHarness(page);
  await page.evaluate(async () => {
    const db = await window.PanamBench!.open("panam");
    try {
      await db.meta.delete("masterKey");
    } finally {
      db.close();
    }
  });
  await page.goto("/backup/");
  await expect(
    page.getByRole("alert").filter({ hasText: "The encryption key is missing" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Unlock with device authentication" })).toHaveCount(
    0,
  );
  await expect(page.getByRole("button", { name: /export|recover|reset/i })).toHaveCount(0);
  await expect(page.getByRole("navigation")).toHaveCount(0);
  await page.goto("/accounts/");
  await expect(accounts(page)).toHaveCount(0);
  await expect(page.getByText("Local migration fixture", { exact: true })).toHaveCount(0);
});
