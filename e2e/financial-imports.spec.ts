import { expect, test } from "@playwright/test";

test.use({ serviceWorkers: "block" });

test.skip(process.env.NEXT_PUBLIC_PANAM_CLOUD_AUTH !== "true", "Uses the cloud static export.");

test("saves a rule and opens staged Gmail results", async ({ page }) => {
  const ownerId = "18b1d201-8bbe-4b1a-ae6e-0e19164ad4ba";
  const ruleId = "b2a1d201-8bbe-4b1a-ae6e-0e19164ad4ba";
  const runId = "13b1d201-8bbe-4b1a-ae6e-0e19164ad4ba";
  const messageId = "71b1d201-8bbe-4b1a-ae6e-0e19164ad4ba";
  const timestamp = "2026-05-04T00:00:00.000Z";
  let rule: Record<string, unknown> | undefined;
  let active = false;
  let finished = false;
  let steps = 0;
  let starts = 0;
  const run = {
    id: runId,
    startedAt: timestamp,
    retryAt: null,
    totalRules: 1,
  };
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/session") return route.fulfill({ json: { ownerId, guest: false } });
    if (path === "/api/workspace/status")
      return route.fulfill({ json: { ownerId, committed: false } });
    expect(route.request().headers()["x-panam-workspace-owner"]).toBe(ownerId);
    if (path.endsWith("/reviews"))
      return route.fulfill({ json: { reviews: [], accounts: [], categories: [], more: false } });
    if (path.endsWith("/rule")) {
      const { rule: fields } = route.request().postDataJSON();
      rule = { ...fields, id: ruleId, version: ruleId, needsRange: true };
      return route.fulfill({ json: { saved: true } });
    }
    if (path.endsWith("/start")) {
      expect(route.request().postDataJSON()).toEqual({
        range: { from: "2026-05-01", to: "2026-05-03" },
      });
      if (++starts === 1)
        return route.fulfill({
          status: 403,
          json: { error: "Use the approved synthetic date for both date fields." },
        });
      active = true;
      return route.fulfill({ json: { id: runId, status: "active" } });
    }
    if (path.endsWith("/step")) {
      if (++steps === 1) return route.fulfill({ json: { status: "retry" } });
      active = false;
      finished = true;
      rule = { ...rule, needsRange: false };
      return route.fulfill({ json: { status: "complete" } });
    }
    if (path.includes("/sources/"))
      return route.fulfill({
        json: {
          more: false,
          sources: [
            {
              id: messageId,
              sender: "alerts@example.invalid",
              subject: "Synthetic statement",
              receivedAt: timestamp,
              status: "staged",
              contentOmitted: false,
              omittedAttachments: 0,
              attachments: [],
              associations: [{ ruleId, kind: "statement", targetId: "bank-fixture" }],
            },
          ],
        },
      });
    if (path.includes("/body/"))
      return route.fulfill({ json: { body: "Synthetic statement line" } });
    if (path === "/api/financial-imports")
      return route.fulfill({
        json: {
          email: "fixture@example.invalid",
          connection: "connected",
          rules: rule ? [rule] : [],
          targets: [{ id: "bank-fixture", group: "account", name: "Fixture Bank" }],
          active: active
            ? {
                ...run,
                status: steps ? "retry" : "pending",
                finishedAt: null,
                finishedRules: 0,
                matched: 0,
                staged: 0,
                omitted: 0,
              }
            : null,
          history: finished
            ? [
                {
                  ...run,
                  status: "complete",
                  finishedAt: timestamp,
                  finishedRules: 1,
                  matched: 1,
                  staged: 1,
                  omitted: 0,
                },
              ]
            : [],
          moreHistory: false,
        },
      });
    return route.fulfill({ status: 404 });
  });
  await page.goto("/email/");
  await page.getByRole("button", { name: "Use this device’s workspace" }).click();
  await expect(page.getByRole("heading", { name: "Financial Imports" })).toBeVisible();
  await expect(page.getByText("fixture@example.invalid · Gmail connected")).toBeVisible();
  await page.getByRole("button", { name: "Add rule" }).click();
  await page.getByLabel("Sender email").fill("alerts@example.invalid");
  await page.getByLabel("Subject contains").fill("statement");
  await page.getByLabel("Import type").selectOption("statement");
  await page.getByLabel("Financial account").selectOption("bank-fixture");
  await page.getByRole("button", { name: "Save rule" }).click();
  await expect(page.getByText("alerts@example.invalid", { exact: true })).toBeVisible();
  const fetchPanel = page.getByRole("region", { name: "Fetch emails" });
  await fetchPanel.getByRole("button", { name: "Fetch Everything" }).click();
  await expect(fetchPanel.getByRole("alert")).toHaveText(
    "Choose both From and Through dates before fetching.",
  );
  expect(starts).toBe(0);
  await page.getByLabel("From", { exact: true }).fill("2026-05-01");
  await page.getByLabel("Through", { exact: true }).fill("2026-05-03");
  await fetchPanel.getByRole("button", { name: "Fetch Everything" }).click();
  await expect(fetchPanel.getByRole("alert")).toHaveText(
    "Use the approved synthetic date for both date fields.",
  );
  await fetchPanel.getByRole("button", { name: "Fetch Everything" }).click();
  await expect(page.getByText(/Fetch interrupted/)).toBeVisible();
  await page.getByRole("button", { name: "Resume fetch" }).click();
  await expect(page.getByText("1 matched · 1 new · 1 of 1 rules checked")).toBeVisible();
  await expect(page.getByText("Synthetic statement", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Show message text" }).click();
  await expect(page.getByText("Synthetic statement line")).toBeVisible();
  await page.getByRole("link", { name: /Local statement review/ }).click();
  await expect(page.getByRole("heading", { name: "Bank/card statement import" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Fetch read-only" })).toHaveCount(0);
  await expect(page.getByText("Search Gmail", { exact: true })).toHaveCount(0);
  await page.goto("/email/transactions/");
  await expect(
    page.getByRole("heading", { name: "Gmail / local transaction import" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Fetch read-only" })).toHaveCount(0);
  await expect(page.getByText("Search Gmail", { exact: true })).toHaveCount(0);
});

test("confirms corrected details and approves only selected reviewed transactions", async ({
  page,
}) => {
  const ownerId = "18b1d201-8bbe-4b1a-ae6e-0e19164ad4ba";
  const version = "13b1d201-8bbe-4b1a-ae6e-0e19164ad4ba";
  const id = "71b1d201-8bbe-4b1a-ae6e-0e19164ad4ba";
  const importedId = "a234a443-acb3-4c7b-b9e9-05c47a0d4b78";
  const initial = {
    id,
    version,
    subject: "Synthetic transaction",
    sender: "alerts@example.invalid",
    receivedAt: "2026-05-04T00:00:00.000Z",
    sourceFormat: "plain",
    extraction: null,
    problem: "Enter the INR amount.",
    accountSuggestion: "ambiguous",
    categorySuggestion: null,
    matches: [],
    duplicateToken: null,
    matchCount: 0,
    confirmed: false,
    canApprove: false,
    status: "incomplete",
    transactionId: null as string | null,
    draft: {
      amountMinor: null,
      type: "expense",
      localDate: "2026-05-03",
      time: null,
      merchantName: "",
      note: "",
      accountId: null,
      categoryId: null,
      paymentMethod: null,
    },
  };
  let review = initial;
  await page.route("**/api/**", async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === "/api/session") return route.fulfill({ json: { ownerId, guest: false } });
    if (pathname === "/api/workspace/status")
      return route.fulfill({ json: { ownerId, committed: false } });
    expect(route.request().headers()["x-panam-workspace-owner"]).toBe(ownerId);
    if (pathname === "/api/financial-imports")
      return route.fulfill({
        json: {
          email: "fixture@example.invalid",
          connection: "disconnected",
          rules: [],
          targets: [],
          active: null,
          history: [],
          moreHistory: false,
        },
      });
    if (pathname.endsWith(`/body/${id}`))
      return route.fulfill({ json: { body: "Synthetic source details" } });
    if (pathname.endsWith("/reviews")) {
      if (route.request().method() === "GET")
        return route.fulfill({
          json: {
            reviews: [review],
            more: false,
            accounts: [
              { id: "bank-fixture", name: "Fixture bank", type: "bank", methods: ["upi", "other"] },
            ],
            categories: [{ id: "groceries", name: "Groceries" }],
          },
        });
      const input = route.request().postDataJSON();
      if (input.operation === "save") {
        expect(input).toMatchObject({
          id,
          version,
          draft: {
            amountMinor: 7109,
            accountId: "bank-fixture",
            categoryId: "groceries",
            merchantName: "Fixture merchant",
          },
        });
        review = {
          ...review,
          confirmed: true,
          status: "pending",
          canApprove: true,
          draft: input.draft,
        };
        return route.fulfill({ json: { outcomes: [{ id, status: "saved" }] } });
      }
      expect(input).toEqual({ operation: "approve", candidates: [{ id, version }] });
      review = { ...review, status: "imported", canApprove: false, transactionId: importedId };
      return route.fulfill({
        json: { outcomes: [{ id, status: "imported", transactionId: importedId }] },
      });
    }
    return route.fulfill({ status: 404 });
  });

  await page.goto("/email/");
  await page.getByRole("button", { name: "Use this device’s workspace" }).click();
  const panel = page.getByRole("region", { name: "Transaction review" });
  await expect(panel.getByText(/Incomplete extraction/)).toBeVisible();
  await expect(panel.getByRole("button", { name: "Approve", exact: true })).toHaveCount(0);
  await panel.getByText("Source and extraction").click();
  await panel.getByRole("button", { name: "Show source message" }).click();
  await expect(panel.getByText("Synthetic source details")).toBeVisible();
  await panel.getByRole("button", { name: "Review details" }).click();
  await panel.getByLabel("Amount (INR)").fill("71.09");
  await panel.getByLabel("Merchant or counterparty").fill("Fixture merchant");
  await panel.getByRole("button", { name: "Financial account" }).click();
  await panel.getByRole("button", { name: "Fixture bank" }).click();
  await panel.getByRole("button", { name: "Category" }).click();
  await panel.getByRole("button", { name: "Groceries" }).click();
  await panel.getByRole("button", { name: "Save confirmed details" }).click();
  await expect(panel.getByText(/Pending review/)).toBeVisible();
  await panel
    .getByRole("checkbox", { name: "Select Synthetic transaction for bulk approval" })
    .check();
  await panel.getByRole("button", { name: "Approve selected (1)" }).click();
  await expect(panel.getByText(/ · Successfully reconciled/)).toBeVisible();
  await expect(panel.getByRole("link", { name: "View ledger transaction" })).toHaveAttribute(
    "href",
    `/flow/detail/?id=${importedId}`,
  );
});
