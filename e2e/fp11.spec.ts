import { expect, test } from "@playwright/test";

async function completeOnboarding(page: import("@playwright/test").Page) {
  await page.goto("/login/");
  await page.getByRole("button", { name: "Continue with local profile" }).click();
  await expect(page).toHaveURL(/\/today\/?$/);
}

test("FP-11 Analyze/Replay/Outlook smoke with persisted transaction", async ({ page }) => {
  await completeOnboarding(page);
  await page.goto("/accounts/new/");
  await page.getByLabel(/Account name/).fill("Bank");
  await page.getByLabel(/Opening balance/).fill("1000.00");
  await page.getByRole("button", { name: "Add account" }).click();
  await expect(page).toHaveURL(/\/accounts\/?$/);

  await page.goto("/flow/new/");
  await page.getByLabel(/^Type/).selectOption("expense");
  await page.getByLabel(/^Amount/).fill("50.00");
  await page.getByLabel(/^Date/).fill("2026-01-15");
  await page.getByLabel(/^Account/).selectOption({ label: "Bank" });
  await page.getByLabel(/^Category/).selectOption({ label: "Meal" });
  await page.getByLabel(/Note/).fill("FP11 smoke");
  await page.getByRole("button", { name: "Add transaction" }).click();
  await expect(page).toHaveURL(/\/flow\/?$/);

  await page.goto("/flow/?date=2026-01-15");
  await expect(page.getByText("FP11 smoke")).toBeVisible();

  await page.goto("/analyze/");
  await expect(page.getByRole("heading", { level: 1, name: "Analyze" })).toBeVisible();
  await page.locator("input[type='date']").first().fill("2026-01-15");
  await expect(page.getByText("Cumulative spend this month vs last month")).toBeVisible();
  await expect(page.getByText("Calendar heat map")).toBeVisible();

  await page.goto("/replay/");
  await expect(page.getByRole("heading", { level: 1, name: "Monthly Replay" })).toBeVisible();
  await page.locator("input[type='month']").fill("2026-01");
  await expect(page.getByText("Major purchases")).toBeVisible();
  await expect(page.getByText("Approximate savings = income − purchases − bills − investments.").first()).toBeVisible();

  await page.goto("/future/");
  await expect(page.getByRole("heading", { level: 1, name: "12-month outlook" })).toBeVisible();
  await expect(page.getByText(/EMI-not-outlook preserved/)).toBeVisible();
});
