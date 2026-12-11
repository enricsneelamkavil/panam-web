import { expect, type Page } from "@playwright/test";

/**
 * First cold-boot gate only.
 *
 * The app intentionally renders "Opening Panam…" while IndexedDB opens and
 * settings load (`src/state/app-init.tsx`, `src/components/layout/app-shell.tsx`).
 * Under a parallel worker burst that state legitimately outlasts the default
 * 5s expect window even though the boot completes correctly (CR2.2/FR6.2).
 *
 * The window must stay strictly inside the 30s per-test budget: a boot that
 * genuinely never completes must surface as this assertion's failure (with a
 * captured page snapshot), not as an opaque whole-test timeout. It is a
 * contention allowance, not a performance acceptance — startup slower than
 * this still fails.
 */
export const COLD_BOOT_TIMEOUT = 20_000;

export async function finishLocalOnboarding(page: Page) {
  await expect(page.getByRole("heading", { level: 1, name: "Welcome to Panam" })).toBeVisible({
    timeout: COLD_BOOT_TIMEOUT,
  });
  await page.getByRole("button", { name: "Continue without an account" }).click();
  await expect(page).toHaveURL(/\/today\/?$/);
  await expect(page.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible();
}

export async function completeOnboarding(page: Page) {
  await page.goto("/login/");
  await finishLocalOnboarding(page);
  // The first worker registration claims the page shortly after onboarding
  // and the app reloads on `controllerchange`. Settle that reload before
  // returning so the caller's next navigation cannot be interrupted by it.
  await waitForServiceWorker(page);
}

function controllerState(page: Page) {
  // Evaluations can throw while the app's controllerchange reload tears the
  // execution context down; callers treat that as "not settled yet".
  return page.evaluate(() => navigator.serviceWorker?.controller?.state ?? null).catch(() => null);
}

/**
 * Wait until an activated service worker controls the current document.
 *
 * The app reloads the page when a freshly activated worker claims it
 * (`controllerchange`, `src/state/service-worker.tsx`). Poll the controller
 * state cheaply first (repeated navigations would exhaust the per-test
 * budget on slow engines), then re-load once and require the controller to
 * already be activated on the settled document, so the remainder of the test
 * runs on a stable controlled page. The activation window stays at 15s.
 */
export async function waitForServiceWorker(page: Page) {
  await expect.poll(() => controllerState(page), { timeout: 15_000 }).toBe("activated");

  try {
    await page.goto(page.url());
  } catch {
    // The controllerchange reload may win this race; observe its page below.
  }
  await page.waitForLoadState("load").catch(() => undefined);
  if ((await controllerState(page)) !== "activated") {
    await expect.poll(() => controllerState(page), { timeout: 15_000 }).toBe("activated");
  }
}

export async function expectShellCaches(page: Page, version: string) {
  await expect
    .poll(() => page.evaluate(() => caches.keys()))
    .toEqual(expect.arrayContaining([`${version}-shell`, `${version}-assets`]));
}
