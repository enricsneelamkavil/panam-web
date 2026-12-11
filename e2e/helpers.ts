import { expect, type Page } from "@playwright/test";

export async function finishLocalOnboarding(page: Page) {
  await expect(page.getByRole("heading", { level: 1, name: "Welcome to Panam" })).toBeVisible();
  await page.getByRole("button", { name: "Continue without an account" }).click();
  await expect(page).toHaveURL(/\/today\/?$/);
  await expect(page.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible();
}

export async function completeOnboarding(page: Page) {
  await page.goto("/login/");
  await finishLocalOnboarding(page);
}

export async function waitForServiceWorker(page: Page) {
  await page.waitForFunction(() => Boolean(navigator.serviceWorker?.controller), null, {
    timeout: 15_000,
  });
  // The app reloads on controllerchange. Inspect a stable controlled document.
  try {
    await page.goto(page.url());
  } catch (error) {
    if (!(error instanceof Error) || !error.message.includes("interrupted by another navigation"))
      throw error;
    await page.waitForLoadState("load");
  }
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const registration = await navigator.serviceWorker.getRegistration();
        return {
          active: registration?.active?.state,
          controller: navigator.serviceWorker.controller?.state,
        };
      }),
    )
    .toEqual({ active: "activated", controller: "activated" });
}

export async function expectShellCaches(page: Page, version: string) {
  await expect
    .poll(() => page.evaluate(() => caches.keys()))
    .toEqual(expect.arrayContaining([`${version}-shell`, `${version}-assets`]));
}
