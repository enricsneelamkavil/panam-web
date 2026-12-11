import { expect, test } from "@playwright/test";

test.use({ serviceWorkers: "block" });
test.skip(process.env.NEXT_PUBLIC_PANAM_CLOUD_AUTH !== "true", "Uses the cloud static export.");

const ownerId = "18b1d201-8bbe-4b1a-ae6e-0e19164ad4ba";
const statementId = "71b1d201-8bbe-4b1a-ae6e-0e19164ad4ba";
const lineId = "81b1d201-8bbe-4b1a-ae6e-0e19164ad4ba";
const accountId = "91b1d201-8bbe-4b1a-ae6e-0e19164ad4ba";
const categoryId = "a1b1d201-8bbe-4b1a-ae6e-0e19164ad4ba";
const timestamp = "2026-05-04T00:00:00.000Z";

const facts = {
  institution: "HDFC Bank",
  accountLastFour: "1234",
  statementDate: "2026-05-01",
  periodStart: "2026-04-01",
  periodEnd: "2026-04-30",
  openingBalance: 100000,
  closingBalance: 95000,
  totalDue: null,
  minimumDue: null,
  dueDate: null,
  creditLimit: null,
  availableCredit: null,
  rewardPoints: null,
  emiSummary: null,
  currency: "INR",
};

const syntheticStatement = {
  id: statementId,
  revision: statementId,
  sourceName: "synthetic-statement.pdf",
  sha256: "a".repeat(64),
  metadata: { ...facts, fieldProvenance: {} },
  sourceDeletedAt: null,
  createdAt: timestamp,
  lines: [
    {
      id: lineId,
      statementId,
      fingerprint: "fp",
      extracted: {
        amountMinor: 500,
        isCredit: false,
        localDate: "2026-04-05",
        description: "Synthetic cafe",
      },
      confirmed: {
        amountMinor: 500,
        isCredit: false,
        localDate: "2026-04-05",
        description: "Synthetic cafe",
        type: "expense",
        accountId,
        categoryId,
        paymentMethod: null,
      },
      transactionId: null,
      decision: null,
    },
  ],
};

test("statement review renders on desktop and mobile with synthetic fixtures", async ({ page }) => {
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/session") return route.fulfill({ json: { ownerId, guest: false } });
    if (path === "/api/workspace/status")
      return route.fulfill({ json: { ownerId, committed: true } });
    expect(route.request().headers()["x-panam-workspace-owner"]).toBe(ownerId);
    if (path === "/api/financial-imports") {
      return route.fulfill({
        json: {
          email: "fixture@example.invalid",
          connection: "connected",
          rules: [],
          targets: [{ id: accountId, group: "account", name: "Synthetic Bank" }],
          active: null,
          history: [],
          moreHistory: false,
        },
      });
    }
    if (path.endsWith("/reviews")) {
      return route.fulfill({
        json: {
          reviews: [],
          accounts: [
            {
              id: accountId,
              name: "Synthetic Bank",
              type: "bank",
              lastFourDigits: "1234",
              methods: ["netBanking", "upi", "other"],
            },
          ],
          categories: [{ id: categoryId, name: "Groceries" }],
          more: false,
        },
      });
    }
    if (path === "/api/financial-imports/statements") {
      return route.fulfill({ json: { statements: [syntheticStatement] } });
    }
    if (path === "/api/financial-imports/statements/passwords")
      return route.fulfill({ json: { credentials: [] } });
    if (path.endsWith("/passwords"))
      return route.fulfill({ json: { saved: true, credential: {} } });
    return route.fulfill({ json: {} });
  });

  await page.goto("/email/");
  await page.getByRole("button", { name: "Use this device’s workspace" }).click();
  await expect(page.getByRole("heading", { name: "Statement review" })).toBeVisible();
  await expect(page.getByText("synthetic-statement.pdf")).toBeVisible();
  await expect(page.getByText(/hdfc bank/i).first()).toBeVisible();
  await expect(page.getByText(/period:/i)).toBeVisible();
  // Unknown fields are shown, not fabricated.
  await expect(page.getByText(/unknown/i).first()).toBeVisible();
  // Synthetic line is rendered for review.
  await expect(page.getByRole("textbox", { name: "Description", exact: true })).toHaveValue(
    "Synthetic cafe",
  );
  // Individual + bulk approval available.
  await expect(page.getByRole("button", { name: /^approve$/i }).first()).toBeVisible();
  await page.getByRole("checkbox", { name: /select synthetic cafe for approval/i }).check();
  await expect(page.getByRole("button", { name: /approve selected/i })).toBeVisible();
  // Saved passwords section.
  await expect(page.getByText(/saved passwords/i).first()).toBeVisible();

  // Source deletion confirmation preserves approved ledger transactions.
  await page.getByRole("button", { name: /remove source/i }).click();
  const dialog = page.getByRole("alertdialog", { name: /confirm source removal/i });
  await expect(
    dialog.getByText(
      /approved ledger transactions, review decisions, source fingerprints and links remain/i,
    ),
  ).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: /remove source, keep ledger transactions/i }),
  ).toBeVisible();

  // Representative layout checks (no horizontal overflow).
  const width = page.viewportSize()!.width;
  const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(scrollWidth).toBeLessThanOrEqual(width + 1);
});
