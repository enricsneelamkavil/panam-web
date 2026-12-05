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
