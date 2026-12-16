import { expect, test } from "@playwright/test";

test.use({ serviceWorkers: "block" });
test.setTimeout(200_000);

async function openLocalWorkspace(page: import("@playwright/test").Page) {
  await page.goto("/login/");
  await page.getByRole("button", { name: "Continue without an account" }).click();
  await expect(page).toHaveURL(/\/today\/?$/);
  await page.goto("/email/");
  await expect(page.getByRole("heading", { name: "Financial Imports" })).toBeVisible();
}

test("actual browser OCR: real Tesseract recognition via app UI", async ({
  page,
}) => {
  const errors: string[] = [];
  const consoleMsgs: string[] = [];
  page.on("console", (msg) => {
    consoleMsgs.push(`[${msg.type()}] ${msg.text()}`);
    if (msg.type() === "error") errors.push(`[${msg.type()}] ${msg.text()}`);
  });
  page.on("pageerror", (err) => errors.push(err.message));
  page.on("requestfailed", (req) => {
    errors.push(`[REQUEST FAILED] ${req.url()} ${req.failure()?.errorText}`);
  });

  await openLocalWorkspace(page);

  await page.getByLabel(/PDF statements/i).setInputFiles(
    "e2e/fixtures/scanned-single-page-statement.pdf",
  );

  await expect(page.getByText("scanned-single-page-statement.pdf")).toBeVisible();

  // Wait for OCR result (up to 2 minutes for traineddata download + recognition)
  await expect(
    page.getByText(/pages; \d+ lines/),
  ).toBeVisible({ timeout: 150_000 });

  await expect(page.getByText("CAFE MOCHA")).toBeVisible({ timeout: 150_000 });
  await expect(page.getByText("SALARY CREDIT")).toBeVisible({ timeout: 150_000 });
  await expect(page.getByText("Ready for review")).toBeVisible({
    timeout: 150_000,
  });

  console.log("=== CONSOLE MSGS ===");
  console.log(consoleMsgs.join("\n"));
  console.log("=== ERRORS ===");
  console.log(errors.join("\n"));

  expect(errors).toHaveLength(0);
});
