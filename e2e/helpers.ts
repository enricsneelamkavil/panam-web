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
