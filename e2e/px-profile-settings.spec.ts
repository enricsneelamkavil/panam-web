import { expect, test } from "@playwright/test";
import { finishLocalOnboarding } from "./helpers";

async function addSyntheticSpending(page: import("@playwright/test").Page) {
  await page.goto("/flow/new/");
  // Type defaults to "expense"; Account and Category are custom button selects.
  await page.getByLabel(/^Amount/).fill("250.00");
  await page.getByLabel(/^Amount/).press("Tab");
  await page.getByLabel(/^Date/).fill("2026-01-15");
  await page.getByRole("button", { name: /^Account/ }).click();
  // Ensure the synthetic account exists (idempotent across tests).
  if (!(await page.getByRole("button", { name: /Synthetic bank/ }).first().isVisible())) {
    await page.getByRole("button", { name: /^Account/ }).click(); // close popover
    await page.goto("/accounts/new/");
    await page.getByLabel(/Account name/).fill("Synthetic bank");
    await page.getByLabel(/Opening balance/).fill("1000.00");
    await page.getByLabel(/Opening balance/).press("Tab");
    await page.getByRole("button", { name: "Add account" }).click();
    // Account created; confirm via body text (navigation-independent).
    await expect(page.locator("body")).toContainText("Synthetic bank", { timeout: 5000 });
    await page.goto("/flow/new/");
    await page.getByRole("button", { name: /^Account/ }).click();
  }
  await page.getByRole("button", { name: /Synthetic bank/ }).first().click();
  await page.getByRole("button", { name: /^Category/ }).click();
  await page.getByRole("button", { name: /Meal/ }).click();
  await page.getByLabel(/Description/).fill("PX synthetic spending");
  // Two "Add transaction" buttons render; target the first (form submit). Submission
  // persists the transaction and stays on /flow/new/ — it does not navigate.
  await page.getByRole("button", { name: "Add transaction" }).first().click();
  await expect(page.getByText("PX synthetic spending")).toBeVisible();
  // Dismiss any open review/entry dialog so subsequent interactions are not intercepted.
  const openDialog = page.locator("dialog[open]");
  if ((await openDialog.count()) > 0) await openDialog.first().press("Escape");
}

test("PX profile identity, navigation, and period toggle", async ({ page }) => {
  await page.goto("/");
  await finishLocalOnboarding(page);
  await addSyntheticSpending(page);

  // Today -> Profile via settings nav / avatar menu.
  await page.goto("/today/");
  await expect(page.getByRole("link", { name: /Profile/ }).first()).toBeVisible({ timeout: 5000 });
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
  // The default settings section is "Preferences", which contains the amountsHidden
  // checkbox; switch to "Money & accounts" only for the salary-day-mode test below.
  // Privacy masking: hide amounts on Overview (custom Checkbox wrapped in its label;
  // the controlled async save means click then poll rather than check()).
  const amountsHidden = page
    .locator("label")
    .filter({ hasText: /Hide amounts on Overview/ })
    .locator("input");
  await expect(amountsHidden).toBeVisible({ timeout: 5000 });
  await amountsHidden.click();
  await expect(amountsHidden).toBeChecked({ timeout: 5000 });
  await page.reload();
  await expect(amountsHidden).toBeChecked({ timeout: 5000 });

  // Salary day mode persists across reload.
  await page.getByRole("button", { name: /Money & accounts/ }).click();
  const salaryDayMode = page
    .getByText(/Salary day mode/)
    .first()
    .locator("..")
    .locator("select");
  await salaryDayMode.selectOption("custom");
  // Wait for the async settings save to complete and the dependent input to render.
  await expect(salaryDayMode).toHaveValue("custom", { timeout: 5000 });
  const salaryDayInput = page
    .locator("label")
    .filter({ hasText: /Salary day \(1–31/ })
    .locator("input");
  await expect(salaryDayInput).toBeVisible({ timeout: 5000 });
  await salaryDayInput.fill("15");
  await page.reload();
  await page.getByRole("button", { name: /Money & accounts/ }).click();
  await expect(
    page.getByText(/Salary day mode/).first().locator("..").locator("select")
  ).toHaveValue("custom");
  await expect(salaryDayInput).toHaveValue("15");

  // Today category breakdown masks amounts.
  await page.goto("/today/");
  await expect(page.getByRole("link", { name: /Categories/ }).first()).toBeVisible({ timeout: 5000 });
  await page.getByRole("link", { name: /Categories/ }).first().click();
  await expect(page.getByText(/Net expense/).first()).toBeVisible();
  await expect(page.getByText("••••").first()).toBeVisible();  // Profile annual-spending chart masks amounts.
  await page.getByRole("link", { name: /Profile/ }).first().click();
  await expect(page).toHaveURL(/\/profile\/?$/);
  await expect(page.getByText("••••").first()).toBeVisible();
});

test("PX future-dated transaction excluded from current profile period", async ({ page }) => {
  await page.goto("/");
  await finishLocalOnboarding(page);
  await addSyntheticSpending(page);

  await page.getByRole("link", { name: /Profile/ }).first().click();
  await expect(page).toHaveURL(/\/profile\/?$/);

  // Add a future-dated transaction; it must not count in the current period total.
  await page.goto("/flow/new/");
  // Type defaults to "expense"; Account and Category are custom button selects.
  await page.getByLabel(/^Amount/).fill("9999.00");
  await page.getByLabel(/^Amount/).press("Tab");
  await page.getByLabel(/^Date/).fill("2027-06-01");
  await page.getByRole("button", { name: /^Account/ }).click();
  await page.getByRole("button", { name: /Synthetic bank/ }).first().click();
  await page.getByRole("button", { name: /^Category/ }).click();
  await page.getByRole("button", { name: /Meal/ }).click();
  await page.getByLabel(/Description/).fill("PX future-dated");
  // Submission persists and stays on /flow/new/ — it does not navigate.
  await page.getByRole("button", { name: "Add transaction" }).first().click();
  await expect(page.getByText("PX future-dated")).toBeVisible();
  const openDialog = page.locator("dialog[open]");
  if ((await openDialog.count()) > 0) await openDialog.first().press("Escape");

  await page.getByRole("link", { name: /Profile/ }).first().click();
  await expect(page.getByText(/Transactions recorded/).first()).toBeVisible();
  // The future-dated row is recorded but does not inflate current-period statistics:
  // the future amount must not appear in current-period spending.
  await expect(page.getByText("₹9,999.00")).not.toBeVisible({ timeout: 5000 });
});
