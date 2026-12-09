import { expect, test } from "@playwright/test";

test("category management scopes the ledger and preserves transactions on delete", async ({
  page,
}) => {
  await page.goto("/login/");
  await page.getByRole("button", { name: "Continue without an account" }).click();
  await expect(page).toHaveURL(/\/today\/?$/);

  await page.goto("/settings/categories/");
  await page.getByRole("button", { name: "Add category" }).click();
  const editor = page.getByRole("dialog", { name: "Add category" });
  await editor.getByLabel("Name", { exact: true }).fill("Coffee break");
  await editor.getByLabel("Group", { exact: true }).fill("Workday");
  await editor.getByLabel("Color index").fill("5");
  await editor.getByRole("button", { name: "Category icon" }).click();
  await expect(editor.getByRole("searchbox", { name: "Search icons" })).toBeFocused();
  await expect(editor.locator("button[aria-pressed]")).toHaveCount(0);
  await editor.getByRole("searchbox", { name: "Search icons" }).fill("coffee");
  await editor
    .getByRole("button", { name: /Coffee/, exact: false })
    .first()
    .click();
  await editor.getByRole("button", { name: "Add category" }).click();
  await expect(
    page.getByRole("region", { name: "Workday" }).getByRole("link", { name: "Coffee break" }),
  ).toBeVisible();

  await page.getByRole("button", { name: "Actions for Coffee break" }).click();
  await page.getByRole("button", { name: "Edit category", exact: true }).click();
  const edit = page.getByRole("dialog", { name: "Edit category" });
  await expect(edit.getByLabel("Color index")).toHaveValue("5");
  await edit.getByLabel("Name", { exact: true }).fill("Coffee");
  await edit.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("link", { name: "Coffee", exact: true })).toBeVisible();

  await page.goto("/accounts/new/");
  await page.getByLabel(/Account name/).fill("Checking account");
  await page.getByLabel(/Opening balance/).fill("1000.00");
  await page.getByRole("button", { name: "Add account" }).click();
  await expect(page).toHaveURL(/\/accounts\/?$/);

  for (const [category, note] of [
    ["Coffee", "Afternoon coffee"],
    ["Meal", "Lunch elsewhere"],
  ] as const) {
    await page.goto("/flow/new/");
    const form = page.locator("form").filter({ has: page.getByLabel("Description") });
    await form.getByLabel(/^Type/).click();
    await form.getByRole("button", { name: "Expense", exact: true }).click();
    await form.getByLabel(/^Amount/).fill("100.00");
    await form.getByLabel(/^Account/).click();
    await form.getByRole("button", { name: /Checking account/ }).click();
    await form.getByLabel(/^Category/).click();
    await form.getByRole("button", { name: category, exact: true }).click();
    await form.getByLabel("Description").fill(note);
    await form.getByRole("button", { name: "Add transaction", exact: true }).click();
    await expect(page).toHaveURL(/\/flow\/?$/);
  }

  await page.goto("/settings/categories/");
  await page.getByRole("link", { name: "Coffee", exact: true }).click();
  await expect(page).toHaveURL(/\/settings\/categories\/detail\/\?id=/);
  await expect(page.getByRole("heading", { level: 1, name: "Coffee" })).toBeVisible();
  await expect(
    page.getByRole("navigation", { name: "Breadcrumb" }).getByRole("link", { name: "Categories" }),
  ).toBeVisible();
  await expect(page.getByText("Net spending · all time")).toBeVisible();
  await expect(page.getByText("₹100.00", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Category", exact: true })).toHaveCount(0);
  const transaction = page.getByRole("link", { name: /Afternoon coffee/ });
  await expect(transaction).toBeVisible();
  await expect(page.getByText("Lunch elsewhere")).toHaveCount(0);
  await page.getByRole("textbox", { name: "Search transactions" }).fill("elsewhere");
  await expect(page.getByText("No transactions match these filters.")).toBeVisible();
  await page.getByRole("button", { name: "Clear search and filters" }).click();
  await transaction.click();
  const detail = page.getByRole("dialog", { name: "Transaction details" });
  await expect(detail).toBeVisible();
  await detail.getByRole("button", { name: "Close" }).click();

  await page.getByRole("button", { name: "Delete category", exact: true }).click();
  const deletion = page.getByRole("dialog", { name: "Delete category" });
  await expect(deletion.getByText(/removes the category from [1-9]\d* references/)).toBeVisible();
  await deletion.getByRole("button", { name: "Confirm delete" }).click();
  await expect(page).toHaveURL(/\/settings\/categories\/?$/);
  await expect(page.getByRole("link", { name: "Coffee", exact: true })).toHaveCount(0);
  await page.goto("/flow/");
  await expect(page.getByRole("link", { name: /Afternoon coffee/ })).toBeVisible();
});
