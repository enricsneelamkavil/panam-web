import { expect, test } from "@playwright/test";

async function completeOnboarding(page: import("@playwright/test").Page) {
  await page.goto("/login/");
  await expect(
    page.getByRole("heading", { level: 1, name: "Set up your local profile" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Continue with local profile" }).click();
  await expect(page).toHaveURL(/\/today\/?$/);
}

test("accounts: empty state, create bank + one cash, edit, safe delete", async ({ page }) => {
  await completeOnboarding(page);

  await page.goto("/accounts/");
  await expect(page.getByRole("heading", { level: 1, name: "Accounts" })).toBeVisible();
  await expect(page.getByText("No accounts yet")).toBeVisible();

  // Create bank account with opening balance.
  await page.getByRole("link", { name: "Add account" }).first().click();
  await expect(page).toHaveURL(/\/accounts\/new\/?$/);
  await page.getByLabel(/Account name/).fill("HDFC Bank");
  await page.getByLabel(/Account type/).selectOption("bank");
  await page.getByLabel(/Opening balance/).fill("1000.00");
  await page.getByRole("button", { name: "Add account" }).click();
  await expect(page).toHaveURL(/\/accounts\/?$/);
  await expect(page.getByText("HDFC Bank")).toBeVisible();

  // Create one cash account.
  await page.getByRole("link", { name: "Add account" }).first().click();
  await page.getByLabel(/Account name/).fill("Cash");
  await page.getByLabel(/Account type/).selectOption("cash");
  await page.getByRole("button", { name: "Add account" }).click();
  await expect(page).toHaveURL(/\/accounts\/?$/);
  await expect(page.getByRole("link", { name: /Cash/ })).toBeVisible();

  // Only one cash: cash option disabled on a second create.
  await page.getByRole("link", { name: "Add account" }).first().click();
  await expect(page.locator('option[value="cash"]')).toBeDisabled();

  // Open detail + edit name.
  await page.goto("/accounts/");
  await page.getByRole("link", { name: /HDFC Bank/ }).click();
  await expect(page).toHaveURL(/\/accounts\/detail\/\?id=/);
  await expect(page.getByRole("heading", { level: 1, name: "HDFC Bank" })).toBeVisible();
  await page.getByRole("link", { name: "Edit" }).click();
  await page.getByLabel(/Account name/).fill("HDFC Current");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page).toHaveURL(/\/accounts\/?$/);
  await expect(page.getByText("HDFC Current")).toBeVisible();

  // Safe delete with confirmation; no data loss / account removed.
  await page.getByRole("link", { name: /HDFC Current/ }).click();
  await page.getByRole("button", { name: "Delete account" }).click();
  await page.getByRole("button", { name: "Confirm delete" }).click();
  await expect(page).toHaveURL(/\/accounts\/?$/);
  await expect(page.getByText("HDFC Current")).toHaveCount(0);
});
