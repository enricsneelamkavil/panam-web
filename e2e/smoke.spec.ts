import { expect, test } from "@playwright/test";

async function completeOnboarding(page: import("@playwright/test").Page) {
  await page.goto("/login/");
  await expect(
    page.getByRole("heading", { level: 1, name: "Set up your local profile" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Continue with local profile" }).click();
  await expect(page).toHaveURL(/\/today\/?$/);
}

test("first launch opens local onboarding and persists completion after reload", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page).toHaveURL(/\/login\/?$/);
  await expect(
    page.getByRole("heading", { level: 1, name: "Set up your local profile" }),
  ).toBeVisible();

  await page.getByRole("button", { name: "Continue with local profile" }).click();
  await expect(page).toHaveURL(/\/today\/?$/);
  await expect(page.getByRole("heading", { level: 1, name: "Today" })).toBeVisible();

  await page.reload();
  await expect(page).toHaveURL(/\/today\/?$/);
  await expect(page.getByRole("heading", { level: 1, name: "Today" })).toBeVisible();
});

test("root opens Today for returning users", async ({ page }) => {
  await completeOnboarding(page);
  await page.goto("/");
  await expect(page).toHaveURL(/\/today\/?$/);
  await expect(page.getByRole("heading", { level: 1, name: "Today" })).toBeVisible();
});

test("primary navigation reaches Flow and Analyze", async ({ page }) => {
  await completeOnboarding(page);

  await page
    .getByRole("navigation", { name: "Primary" })
    .getByRole("link", { name: "Flow", exact: true })
    .first()
    .click();
  await expect(page).toHaveURL(/\/flow\/?$/);
  await expect(page.getByRole("heading", { level: 1, name: "Flow" })).toBeVisible();

  await page
    .getByRole("navigation", { name: "Primary" })
    .getByRole("link", { name: "Analyze", exact: true })
    .first()
    .click();
  await expect(page).toHaveURL(/\/analyze\/?$/);
  await expect(page.getByRole("heading", { level: 1, name: "Analyze" })).toBeVisible();
});

test("mobile bottom navigation and Add are reachable", async ({ page }) => {
  await completeOnboarding(page);
  await page.setViewportSize({ width: 390, height: 844 });

  await expect(page.getByRole("navigation", { name: "Primary" }).last()).toBeVisible();
  await page
    .getByRole("navigation", { name: "Primary" })
    .getByRole("link", { name: "Flow", exact: true })
    .last()
    .click();
  await expect(page).toHaveURL(/\/flow\/?$/);

  await page.getByRole("link", { name: "Add transaction" }).click();
  await expect(page).toHaveURL(/\/flow\/new\/?$/);
});

test("desktop sidebar remains usable", async ({ page }) => {
  await completeOnboarding(page);
  await page.setViewportSize({ width: 1280, height: 800 });

  await expect(page.getByRole("navigation", { name: "Primary" }).first()).toBeVisible();
  await expect(page.getByRole("navigation", { name: "More" })).toBeVisible();
  await page
    .getByRole("navigation", { name: "Primary" })
    .getByRole("link", { name: "Analyze", exact: true })
    .first()
    .click();
  await expect(page).toHaveURL(/\/analyze\/?$/);
});

test("placeholder route is directly addressable", async ({ page }) => {
  await completeOnboarding(page);
  await page.goto("/settings/categories/");
  await expect(page.getByRole("heading", { level: 1, name: "Categories" })).toBeVisible();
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

test("static detail route accepts a well-formed reference", async ({ page }) => {
  await completeOnboarding(page);
  await page.goto("/flow/detail/?id=3f2504e0-4f89-41d3-9a0c-0305e82c3301");
  await expect(page.getByRole("heading", { level: 1, name: "Transaction detail" })).toBeVisible();
  await expect(page.getByText(/Reference: id=3f2504e0/)).toBeVisible();
});
