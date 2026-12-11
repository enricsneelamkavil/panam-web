import { expect, test } from "@playwright/test";
import { COLD_BOOT_TIMEOUT, completeOnboarding, finishLocalOnboarding } from "./helpers";

async function openWorkspaceDestination(page: import("@playwright/test").Page, name: string) {
  const workspace = page.getByRole("navigation", { name: "Workspace" }).first();
  if (await workspace.isVisible()) {
    await workspace.getByRole("link", { name, exact: true }).click();
    return;
  }

  const primary = page.getByRole("navigation", { name: "Primary" });
  const bottomLink = primary.getByRole("link", { name, exact: true });
  if (await bottomLink.isVisible()) {
    await bottomLink.click();
    return;
  }

  await primary.getByRole("button", { name: "More", exact: true }).click();
  await page
    .getByRole("navigation", { name: "Workspace" })
    .last()
    .getByRole("link", { name, exact: true })
    .click();
}

test("first launch opens local onboarding and persists completion after reload", async ({
  page,
}) => {
  await page.goto("/");
  // The root route redirects once app initialization resolves; under a
  // parallel worker burst that redirect legitimately outlasts the default
  // expect window while the "Opening Panam…" state is still on screen. The
  // window stays strictly inside the 30s test budget so a boot that never
  // completes still reports this assertion, not an opaque test timeout.
  await expect(page).toHaveURL(/\/login\/?$/, { timeout: COLD_BOOT_TIMEOUT });
  await finishLocalOnboarding(page);

  await page.reload();
  await expect(page).toHaveURL(/\/today\/?$/);
  await expect(page.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible();
});

test("root opens Overview for returning users", async ({ page }) => {
  await completeOnboarding(page);
  await page.goto("/");
  await expect(page).toHaveURL(/\/today\/?$/);
  await expect(page.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible();
});

test("navigation reaches Transactions and Insights", async ({ page }) => {
  await completeOnboarding(page);
  await openWorkspaceDestination(page, "Transactions");
  await expect(page).toHaveURL(/\/flow\/?$/);
  await expect(page.getByRole("heading", { level: 1, name: "Transactions" })).toBeVisible();

  await openWorkspaceDestination(page, "Insights");
  await expect(page).toHaveURL(/\/analyze\/?$/);
  await expect(page.getByRole("heading", { level: 1, name: "Insights" })).toBeVisible();
});

test("mobile bottom navigation and Add are reachable", async ({ page }) => {
  await completeOnboarding(page);
  await page.setViewportSize({ width: 390, height: 844 });

  await expect(page.getByRole("navigation", { name: "Primary" }).last()).toBeVisible();
  await page
    .getByRole("navigation", { name: "Primary" })
    .getByRole("link", { name: "Transactions", exact: true })
    .last()
    .click();
  await expect(page).toHaveURL(/\/flow\/?$/);

  await page
    .getByRole("navigation", { name: "Primary" })
    .getByRole("button", { name: "Add transaction" })
    .click();
  // The quick-entry panel mounts through a React state update; require the
  // open dialog before using the link inside it so a re-render cannot detach
  // the element between resolution and click.
  const addPanel = page.getByRole("dialog", { name: "Add transaction" });
  await expect(addPanel).toBeVisible();
  await addPanel.getByRole("link", { name: "Full entry & import tools" }).click();
  await expect(page).toHaveURL(/\/flow\/new\/?$/);
});

test("desktop sidebar remains usable", async ({ page }) => {
  await completeOnboarding(page);
  await page.setViewportSize({ width: 1280, height: 800 });

  await expect(page.getByRole("navigation", { name: "Workspace" }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "More destinations" })).toBeVisible();
  await page
    .getByRole("navigation", { name: "Workspace" })
    .getByRole("link", { name: "Insights", exact: true })
    .first()
    .click();
  await expect(page).toHaveURL(/\/analyze\/?$/);
});

test("placeholder route is directly addressable", async ({ page }) => {
  await completeOnboarding(page);
  await page.goto("/settings/categories/");
  await expect(page.getByRole("heading", { level: 1, name: "Categories" })).toBeVisible();
});

test("direct navigation and refresh preserve startup without React hydration errors", async ({
  page,
}) => {
  const pageErrors: string[] = [];
  const hydrationConsoleErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("console", (message) => {
    if (
      message.type() === "error" &&
      /#418|hydration|hydrated server|text content does not match|minified react error/i.test(
        message.text(),
      )
    ) {
      hydrationConsoleErrors.push(message.text());
    }
  });

  await completeOnboarding(page);
  await page.goto("/accounts/");
  await expect(page.getByRole("heading", { level: 1, name: "Accounts" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: "Accounts" })).toBeVisible();

  expect(
    pageErrors.filter((message) =>
      /#418|hydration|hydrated server|text content does not match|minified react error/i.test(
        message,
      ),
    ),
  ).toEqual([]);
  expect(hydrationConsoleErrors).toEqual([]);
});

test("browser back and forward navigation work", async ({ page }) => {
  await completeOnboarding(page);
  await page.goto("/flow/");
  await page.goBack();
  await expect(page).toHaveURL(/\/today\/?$/);
  await page.goForward();
  await expect(page).toHaveURL(/\/flow\/?$/);
});

test("light and dark theme persists across reload", async ({ page }) => {
  await completeOnboarding(page);

  const toggle = page.getByRole("button", { name: "Toggle color theme" });
  const wasDark = await page.evaluate(() => document.documentElement.classList.contains("dark"));
  await toggle.click();
  const afterToggle = await page.evaluate(() =>
    document.documentElement.classList.contains("dark"),
  );
  expect(afterToggle).toBe(!wasDark);

  await page.reload();
  const afterReload = await page.evaluate(() =>
    document.documentElement.classList.contains("dark"),
  );
  expect(afterReload).toBe(!wasDark);
});

test("static detail route handles a missing reference", async ({ page }) => {
  await completeOnboarding(page);
  await page.goto("/flow/detail/");
  await expect(page.getByRole("heading", { level: 1, name: "Missing reference" })).toBeVisible();
});

test("static detail route handles an invalid reference", async ({ page }) => {
  await completeOnboarding(page);
  await page.goto("/flow/detail/?id=sample");
  await expect(page.getByRole("heading", { level: 1, name: "Invalid reference" })).toBeVisible();
});

test("static detail route reports a well-formed missing reference", async ({ page }) => {
  await completeOnboarding(page);
  await page.goto("/flow/detail/?id=3f2504e0-4f89-41d3-9a0c-0305e82c3301");
  await expect(page.getByRole("heading", { level: 1, name: "Record not found" })).toBeVisible();
});
