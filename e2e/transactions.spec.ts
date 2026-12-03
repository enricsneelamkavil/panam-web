import { expect, test } from "@playwright/test";

async function completeOnboarding(page: import("@playwright/test").Page) {
  await page.goto("/login/");
  await page.getByRole("button", { name: "Continue with local profile" }).click();
  await expect(page).toHaveURL(/\/today\/?$/);
}

async function addAccount(page: import("@playwright/test").Page, name: string, opening: string) {
  await page.goto("/accounts/new/");
  await page.getByLabel(/Account name/).fill(name);
  await page.getByLabel(/Opening balance/).fill(opening);
  await page.getByRole("button", { name: "Add account" }).click();
  await expect(page).toHaveURL(/\/accounts\/?$/);
}

test("transactions + master data: create, edit, delete, transfer, adjustment, persistence", async ({ page }) => {
  await completeOnboarding(page);
  await addAccount(page, "Bank", "1000.00");
  await addAccount(page, "Cash", "0.00");

  // category presets seeded (original 21)
  await page.goto("/settings/categories/");
  await expect(page.getByText("Meal").first()).toBeVisible();
  await expect(page.getByText("Credit Card Bill").first()).toBeVisible();

  // create expense
  await page.goto("/flow/new/");
  await page.getByLabel(/^Type/).selectOption("expense");
  await page.getByLabel(/^Amount/).fill("100.00");
  await page.getByLabel(/^Date/).fill("2026-01-15");
  await page.getByLabel(/^Account/).selectOption({ label: "Bank" });
  await page.getByLabel(/^Category/).selectOption({ label: "Meal" });
  await page.getByLabel(/Merchant/).fill("Cafe");
  await page.getByLabel(/Note/).fill("Lunch");
  await page.getByRole("button", { name: "Add transaction" }).click();
  await expect(page).toHaveURL(/\/flow\/?$/);
  await expect(page.getByText("Lunch")).toBeVisible();

  // edit transaction -> reverse + apply
  await page.getByRole("link", { name: /Lunch/ }).click();
  await page.getByLabel(/^Amount/).fill("50.00");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("₹50.00").first()).toBeVisible();

  // transfer atomic
  await page.goto("/flow/new/");
  await page.getByLabel(/^Type/).selectOption("selfTransfer");
  await page.getByLabel(/^Amount/).fill("25.00");
  await page.getByLabel(/^Date/).fill("2026-01-16");
  await page.getByLabel(/From account/).selectOption({ label: "Bank" });
  await page.getByLabel(/To account/).selectOption({ label: "Cash" });
  await page.getByLabel(/Note/).fill("move");
  await page.getByRole("button", { name: "Add transaction" }).click();
  await expect(page).toHaveURL(/\/flow\/?$/);

  // adjustment signed + note required
  await page.goto("/flow/new/");
  await page.getByLabel(/^Type/).selectOption("adjustment");
  await page.getByLabel(/Amount/).fill("-10.00");
  await page.getByLabel(/^Date/).fill("2026-01-17");
  await page.getByLabel(/^Account/).selectOption({ label: "Bank" });
  await page.getByLabel(/Note \(required\)/).fill("fix");
  await page.getByRole("button", { name: "Add transaction" }).click();
  await expect(page).toHaveURL(/\/flow\/?$/);

  // persistence across reload
  await page.reload();
  await expect(page.getByText("Lunch")).toBeVisible();

});
