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
test.skip(process.env.NEXT_PUBLIC_PANAM_CLOUD_AUTH !== "true", "Uses the cloud-enabled export.");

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
    const path = new URL(route.request().url()).pathname;
    const digest = createHash("sha256").update(workspaceText(workspace)).digest("hex");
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

function accounts(page: Page) {
  return page.getByRole("heading", { level: 1, name: "Accounts", exact: true });
}

async function unlock(page: Page, value = passphrase) {
  await page.getByLabel("App lock passphrase").fill(value);
  await page.getByRole("button", { name: "Unlock with passphrase" }).click();
}

async function configurePassphrase(page: Page) {
  await page.goto("/settings/#security");
  await page.getByLabel("New local passphrase").fill(passphrase);
  await page.getByRole("button", { name: "Set passphrase and enable lock" }).click();
  await expect(page.getByRole("heading", { name: "Panam is locked" })).toBeVisible();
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
        await repo.seedLegacyAppLockPassphrase(repo.unitOfWorkFor(db).ctx, cloudPassphrase);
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
  await page.evaluate(async () => {
    const db = await window.PanamBench!.open("panam");
    try {
      await db.meta.delete("local.appLockEnrollment");
    } finally {
      db.close();
    }
  });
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
    page.getByRole("alert").filter({ hasText: "Legacy device authentication cannot unlock it" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: /authenticator|export/i })).toHaveCount(0);
  await expect(accounts(page)).toHaveCount(0);
  expect(
    await page.evaluate(() => sessionStorage.getItem("al1-synthetic-assertion-requested")),
  ).toBeNull();
});

const recoveredPassphrase = "synthetic-recovered-browser-passphrase";
const recoveryStart = "**/api/app-lock/recovery/start";
const recoveryConsume = "**/api/app-lock/recovery/consume";

async function mockRecovery(context: BrowserContext) {
  let binding: string | undefined;
  let appOrigin: string;
  let verified = false;
  await context.route(recoveryStart, async (route) => {
    expect(route.request().headers()["x-panam-workspace-owner"]).toBe(ownerA);
    appOrigin = new URL(route.request().url()).origin;
    binding = route.request().headers()["x-panam-recovery-binding"];
    expect(binding).toMatch(/^[a-f0-9]{64}$/);
    verified = false;
    await route.fulfill({
      json: { url: "https://accounts.google.com/synthetic-app-lock-recovery" },
    });
  });
  await context.route("https://accounts.google.com/synthetic-app-lock-recovery", async (route) => {
    const callback = `${appOrigin}/api/integrations/google/callback?state=synthetic-recovery`;
    await route.fulfill({
      contentType: "text/html",
      body: `<script>location.replace(${JSON.stringify(callback)})</script>`,
    });
  });
  await context.route(
    "**/api/integrations/google/callback?state=synthetic-recovery",
    async (route) => {
      verified = true;
      await route.fulfill({
        contentType: "text/html",
        body: '<script>location.replace("/today/?app-lock-recovery=verified")</script>',
      });
    },
  );
  await context.route(recoveryConsume, async (route) => {
    const headers = route.request().headers();
    expect(headers["x-panam-workspace-owner"]).toBe(ownerA);
    expect(headers["x-panam-recovery-binding"]).toBe(binding);
    expect(verified).toBe(true);
    verified = false;
    await route.fulfill({ status: 204 });
  });
}

async function beginRecovery(page: Page) {
  await page.getByRole("button", { name: "Recover app lock with Google" }).click();
  await expect(page.getByRole("heading", { name: "Replace app lock passphrase" })).toBeVisible();
}

for (const damaged of [false, true]) {
  test(`Google recovery stays locked with a ${damaged ? "damaged" : "forgotten"} passphrase`, async ({
    context,
    page,
  }) => {
    await loadHarness(page);
    const workspace = await seed(
      page,
      damaged ? "fixture-al1-recover" : "panam",
      "Recovery fixture bank",
      !damaged,
    );
    if (!damaged) {
      await page.evaluate(async (ownerId) => {
        const repo = window.PanamBench!;
        await repo.legacyWorkspaceOwner(ownerId);
        await repo.downloadedWorkspaceSelected(ownerId, false);
      }, ownerA);
    }
    await mockSessionAndWorkspace(context, workspace, workspace, false);
    await mockRecovery(context);
    if (damaged) {
      await configurePassphrase(page);
      await loadHarness(page);
      await page.evaluate(async (ownerId) => {
        const db = await window.PanamBench!.open(`panam-cloud-${ownerId}`);
        try {
          const record = await db.secrets.where("kind").equals("appLock").first();
          if (!record) throw new Error("Missing synthetic lock record.");
          const ciphertext = record.ciphertext.slice(0);
          new Uint8Array(ciphertext).fill(0);
          await db.secrets.put({ ...record, ciphertext });
        } finally {
          db.close();
        }
      }, ownerA);
    } else {
      // A successful local unlock binds the legacy credential before the owner forgets it.
      await page.goto("/accounts/");
      await unlock(page);
      await expect(accounts(page)).toBeVisible();
    }
    await page.goto("/accounts/");
    const ledger = page.getByText("Recovery fixture bank", { exact: true });
    await expect(ledger).toHaveCount(0);
    await beginRecovery(page);
    await expect(page.getByRole("heading", { level: 1, name: "Today" })).toHaveCount(0);
    await expect(ledger).toHaveCount(0);
    await page.getByLabel("New recovery passphrase").fill(recoveredPassphrase);
    await page.getByRole("button", { name: "Save new passphrase" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Passphrase replaced" })).toBeVisible();
    await expect(ledger).toHaveCount(0);
    await page.goto("/accounts/");
    await expect(accounts(page)).toHaveCount(0);
    await unlock(page, passphrase);
    await expect(page.getByText("Incorrect passphrase.", { exact: true })).toBeVisible();
    await expect(ledger).toHaveCount(0);
    await unlock(page, recoveredPassphrase);
    await expect(ledger).toBeVisible();
    await expect(page.getByText("₹1,234.56").first()).toBeVisible();
  });
}

test("cross-tab sign-out during Google recovery discards the flow and keeps the old credential", async ({
  context,
  page,
}) => {
  await loadHarness(page);
  const workspace = await seed(page, "fixture-al1-recover-signout", "Recovery sign-out fixture");
  await mockSessionAndWorkspace(context, workspace, workspace, false);
  await mockRecovery(context);
  await configurePassphrase(page);
  const otherTab = await context.newPage();
  await otherTab.goto("/offline.html");
  await page.bringToFront();
  await beginRecovery(page);
  let release!: () => void;
  const responseCanFinish = new Promise<void>((resolve) => {
    release = resolve;
  });
  await context.route(recoveryConsume, async (route) => {
    await responseCanFinish;
    await route.fulfill({ status: 204 }).catch(() => {});
  });
  await page.getByLabel("New recovery passphrase").fill(recoveredPassphrase);
  const submitted = page.waitForRequest(recoveryConsume);
  await page.getByRole("button", { name: "Save new passphrase" }).click();
  await submitted;
  try {
    await otherTab.evaluate(
      (key) => localStorage.setItem(key, "locked:synthetic-signout"),
      lockEvent,
    );
    await expect(page).toHaveURL(/\/login\/$/);
    await expect(page.getByText("Recovery sign-out fixture", { exact: true })).toHaveCount(0);
    expect(
      await page.evaluate(() => sessionStorage.getItem("panam.cloud.app-lock-recovery")),
    ).toBeNull();
  } finally {
    release();
  }
  await otherTab.evaluate((key) => localStorage.removeItem(key), lockEvent);
  await page.goto("/accounts/");
  await expect(accounts(page)).toHaveCount(0);
  await unlock(page, recoveredPassphrase);
  await expect(page.getByText("Incorrect passphrase.", { exact: true })).toBeVisible();
  await unlock(page);
  await expect(page.getByText("Recovery sign-out fixture", { exact: true })).toBeVisible();
});

test.describe("verified device authentication", () => {
  test.use({ baseURL: `http://localhost:${process.env.PANAM_E2E_PORT ?? 3100}` });

  test("virtual authenticator enrollment is passphrase-gated and unlocks an authorized offline cache", async ({
    browserName,
    context,
    page,
  }) => {
    test.skip(
      browserName !== "chromium",
      "Playwright exposes a virtual WebAuthn authenticator through Chromium CDP.",
    );
    const cdp = await context.newCDPSession(page);
    await cdp.send("WebAuthn.enable");
    const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
      options: {
        protocol: "ctap2",
        transport: "internal",
        hasUserVerification: true,
        isUserVerified: true,
        automaticPresenceSimulation: true,
      },
    });
    await loadHarness(page);
    const a = await seed(page, "device-fixture-a", "Device-authenticated owner A");
    const b = await seed(page, "device-fixture-b", "Device-authenticated owner B");
    const api = await mockSessionAndWorkspace(context, a, b);
    await page.goto("/accounts/");
    await expect(accounts(page)).toBeVisible();
    await loadHarness(page);
    await page.evaluate(
      async ({ ownerA, passphrase }) => {
        const repo = window.PanamBench!;
        const db = await repo.open(`panam-cloud-${ownerA}`);
        try {
          await repo.seedLegacyAppLockPassphrase(repo.unitOfWorkFor(db).ctx, passphrase);
        } finally {
          db.close();
        }
      },
      { ownerA, passphrase },
    );
    await page.goto("/settings/#security");
    await expect(
      page.getByRole("button", { name: "Unlock with device authentication" }),
    ).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Recover app lock with Google" })).toHaveCount(0);
    await unlock(page);
    const pass = page.getByLabel("Current passphrase for device authentication");
    const enroll = page.getByRole("button", { name: "Set up device authentication" });
    await pass.fill("incorrect-app-lock-fixture");
    await enroll.click();
    await expect(page.getByText("Incorrect passphrase.")).toBeVisible();
    expect(
      (await cdp.send("WebAuthn.getCredentials", { authenticatorId })).credentials,
    ).toHaveLength(0);
    await pass.fill(passphrase);
    await enroll.click();
    await expect(page.getByRole("button", { name: "Replace device authentication" })).toBeVisible();
    expect(
      (await cdp.send("WebAuthn.getCredentials", { authenticatorId })).credentials,
    ).toHaveLength(1);

    api.setOffline(true);
    await page.goto("/accounts/");
    await expect(accounts(page)).toHaveCount(0);
    const deviceUnlock = page.getByRole("button", { name: "Unlock with device authentication" });
    await deviceUnlock.click();
    await expect(page.getByText("Device-authenticated owner A", { exact: true })).toBeVisible();

    api.setOffline(false);
    const otherTab = await context.newPage();
    await otherTab.goto("/offline.html");
    const lockOtherTabs = (locked: boolean) =>
      otherTab.evaluate(
        ({ key, locked }) => {
          if (locked) localStorage.setItem(key, "locked:synthetic-device-switch");
          else localStorage.removeItem(key);
        },
        { key: lockEvent, locked },
      );

    await page.goto("/accounts/");
    await cdp.send("WebAuthn.setAutomaticPresenceSimulation", {
      authenticatorId,
      enabled: false,
    });
    await deviceUnlock.click();
    await expect(page.getByRole("button", { name: "Waiting for device…" })).toBeVisible();
    api.switchTo(ownerB);
    await lockOtherTabs(true);
    await expect(page).toHaveURL(/\/login\/$/);
    await cdp.send("WebAuthn.setAutomaticPresenceSimulation", { authenticatorId, enabled: true });
    await lockOtherTabs(false);
    await page.goto("/accounts/");
    await expect(page.getByText("Device-authenticated owner B", { exact: true })).toBeVisible();
    await expect(page.getByText("Device-authenticated owner A", { exact: true })).toHaveCount(0);

    api.switchTo(ownerA);
    await lockOtherTabs(true);
    await expect(page).toHaveURL(/\/login\/$/);
    await lockOtherTabs(false);
    await page.goto("/accounts/");
    await expect(accounts(page)).toHaveCount(0);
    await deviceUnlock.click();
    await expect(page.getByText("Device-authenticated owner A", { exact: true })).toBeVisible();

    api.linkGuest();
    await page.goto("/accounts/");
    await expect(page.getByRole("button", { name: "Recover app lock with Google" })).toHaveCount(0);
    await deviceUnlock.click();
    await expect(page.getByText("Device-authenticated owner A", { exact: true })).toBeVisible();

    api.setOffline(true);
    await page.evaluate(() => {
      const key = "panam.cloud.offline-owner";
      const value = JSON.parse(localStorage.getItem(key)!);
      localStorage.setItem(key, JSON.stringify({ ...value, expiresAt: Date.now() - 1 }));
    });
    await page.reload();
    await expect(page.getByText("Connect to the internet to verify your session.")).toBeVisible();
    await expect(deviceUnlock).toHaveCount(0);
    await expect(accounts(page)).toHaveCount(0);
  });
});
