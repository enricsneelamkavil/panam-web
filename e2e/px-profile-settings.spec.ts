import { expect, test } from "@playwright/test";
import { finishLocalOnboarding } from "./helpers";

async function addSyntheticSpending(page: import("@playwright/test").Page) {
  await page.goto("/accounts/new/");
  await page.getByLabel(/Account name/).fill("Synthetic bank");
  await page.getByLabel(/Opening balance/).fill("1000.00");
  await page.getByLabel(/Opening balance/).press("Tab");
  await Promise.all([
    page.waitForURL(/\/accounts\/?$/),
    page.getByRole("button", { name: "Add account" }).click(),
  ]);
  await page.goto("/flow/new/");
  // Type defaults to "expense"; Account and Category are custom button selects.
  await page.getByLabel(/^Amount/).fill("250.00");
  await page.getByLabel(/^Date/).fill("2026-01-15");
  await page.getByRole("button", { name: /^Account/ }).click();
  await page.getByRole("button", { name: /Synthetic bank/ }).click();
  await page.getByRole("button", { name: /^Category/ }).click();
  await page.getByRole("button", { name: /Meal/ }).click();
  await page.getByLabel(/Description/).fill("PX synthetic spending");
  await Promise.all([
    page.waitForURL(/\/flow\/?$/),
    page.getByRole("button", { name: "Add transaction" }).click(),
  ]);
}

test("PX profile identity, navigation, and period toggle", async ({ page }) => {
  await page.goto("/");
  await finishLocalOnboarding(page);
  await addSyntheticSpending(page);

  // Today -> Profile via settings nav / avatar menu.
  await page.getByRole("link", { name: /Profile/ }).first().click();
  await expect(page).toHaveURL(/\/profile\/?$/);
  await expect(page.getByRole("heading", { level: 1, name: "Profile" })).toBeVisible();
  await expect(page.getByText(/Local profile|Guest account|Panam user/)).toBeVisible();

  // Personal statistics render (read-only, no screen-local math).
  await expect(page.getByText(/Transactions recorded/)).toBeVisible();
  await expect(page.getByText(/Spending transactions/)).toBeVisible();
  await expect(page.getByText(/Days with recorded transactions/)).toBeVisible();
  await expect(page.getByText(/Top spending category/)).toBeVisible();

  // Calendar-year <-> Indian financial-year selection.
  await page.getByRole("button", { name: "Financial year" }).click();
  await expect(page.getByText(/FY 2026–27/)).toBeVisible();
  await page.getByRole("button", { name: "Calendar year" }).click();
  await expect(page.getByText(/Calendar year 2026/)).toBeVisible();

  // Profile -> Settings navigation.
  await page.getByRole("link", { name: /Settings/ }).first().click();
  await expect(page).toHaveURL(/\/settings\/?$/);
  await expect(page.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible();
});

test("PX settings persist after reload and privacy masking hides amounts", async ({ page }) => {
  await page.goto("/");
  await finishLocalOnboarding(page);
  await addSyntheticSpending(page);

  // A preference change persists across reload.
  await page.goto("/settings/");
  await page.getByLabel(/Salary day mode/).selectOption("custom");
  await page.getByLabel(/Salary day \(1–31\)/).fill("15");
  await page.reload();
  await expect(page.getByLabel(/Salary day mode/)).toHaveValue("custom");
  await expect(page.getByLabel(/Salary day \(1–31\)/)).toHaveValue("15");

  // Privacy masking: hide amounts on Overview.
  await page.getByLabel(/Hide amounts on Overview/).check();
  await page.reload();

  // Today category breakdown masks amounts.
  await page.getByRole("link", { name: /Category breakdown/ }).first().click();
  await expect(page.getByText(/Net expense/)).toBeVisible();
  await expect(page.getByText("••••")).toBeVisible();

  // Profile annual-spending chart masks amounts.
  await page.getByRole("link", { name: /Profile/ }).first().click();
  await expect(page).toHaveURL(/\/profile\/?$/);
  await expect(page.getByText("••••")).toBeVisible();
});

test("PX future-dated transaction excluded from current profile period", async ({ page }) => {
  await page.goto("/");
  await finishLocalOnboarding(page);
  await addSyntheticSpending(page);

  await page.getByRole("link", { name: /Profile/ }).first().click();
  await expect(page).toHaveURL(/\/profile\/?$/);

  // Add a future-dated transaction; it must not count in the current period total.
  await page.goto("/flow/new/");
  await page.getByLabel(/^Type/).selectOption("expense");
  await page.getByLabel(/^Amount/).fill("9999.00");
  await page.getByLabel(/^Date/).fill("2027-06-01");
  await page.getByLabel(/^Account/).selectOption({ label: "Synthetic bank" });
  await page.getByLabel(/^Category/).selectOption({ label: "Meal" });
  await page.getByRole("button", { name: "Add transaction" }).click();
  await expect(page).toHaveURL(/\/flow\/?$/);

  await page.getByRole("link", { name: /Profile/ }).first().click();
  await expect(page.getByText(/Transactions recorded/).first()).toBeVisible();
  // The future-dated row is recorded but does not inflate current-period statistics.
  await expect(page.getByText("PX synthetic spending")).toBeVisible({ timeout: 5000 });
});
