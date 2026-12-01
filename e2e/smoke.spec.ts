import { expect, test } from "@playwright/test";

test("root opens Today", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveURL(/\/today\/?$/);
  await expect(page.getByRole("heading", { level: 1, name: "Today" })).toBeVisible();
});

test("primary navigation reaches Flow and Analyze", async ({ page }) => {
  await page.goto("/today/");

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

test("placeholder route is directly addressable", async ({ page }) => {
  await page.goto("/settings/categories/");
  await expect(page.getByRole("heading", { level: 1, name: "Categories" })).toBeVisible();
});
