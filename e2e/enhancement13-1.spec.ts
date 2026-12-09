import { expect, test, type Page } from "@playwright/test";
import { mkdir } from "node:fs/promises";

const screenshotDir = "screenshots/enhancement-13.1";
const base = { createdAt: 1, updatedAt: 1, deviceId: "synthetic-13.1" };

async function completeOnboarding(page: Page) {
  await page.goto("/login/");
  const local = page.getByRole("button", { name: "Continue with local profile" });
  const guest = page.getByRole("button", { name: "Continue without an account" });
  await local.or(guest).first().waitFor();
  if (await local.isVisible().catch(() => false)) await local.click();
  else await guest.click();
  await expect(page).toHaveURL(/\/today\/?$/);
}

async function seedRows(page: Page, stores: string[], rowsByStore: Record<string, unknown[]>) {
  await page.evaluate(
    async ({ stores, rowsByStore }) => {
      function req<T>(request: IDBRequest<T>): Promise<T> {
        return new Promise((resolve, reject) => {
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
      }
      const db = await req(indexedDB.open("panam"));
      const tx = db.transaction(stores, "readwrite");
      for (const store of stores) {
        for (const row of rowsByStore[store] ?? []) tx.objectStore(store).put(row);
      }
      await new Promise((resolve, reject) => {
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
      db.close();
    },
    { stores, rowsByStore },
  );
}

async function seedTransactions(page: Page) {
  await page.goto("/today/");
  await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();
  const accountId = crypto.randomUUID();
  const today = new Date();
  const transactions = [] as Record<string, unknown>[];
  for (let i = 1; i <= 9; i += 1) {
    const date = new Date(Date.UTC(today.getFullYear(), today.getMonth(), i));
    transactions.push({
      ...base,
      id: crypto.randomUUID(),
      amountMinor: 10_000 + i * 2_500,
      occurredAt: date.getTime(),
      localDate: date.toISOString().slice(0, 10),
      note: `Synthetic expense ${i}`,
      type: "expense",
      accountId,
      isSplit: false,
      isLendingRepayment: false,
      isCardPaymentSettlement: false,
    });
  }
  await seedRows(page, ["accounts", "transactions"], {
    accounts: [
      { ...base, id: accountId, name: "Synthetic checking", type: "bank", balanceMinor: 500_000 },
    ],
    transactions,
  });
}

async function seedInvestments(page: Page) {
  await page.goto("/today/");
  const investment = (name: string, amountMinor: number, currentValueMinor: number) => ({
    ...base,
    id: crypto.randomUUID(),
    instrumentType: "mutualFund",
    name,
    amountMinor,
    currentValueMinor,
    date: "2026-01-01",
    note: "",
    isRecurring: false,
    isActive: true,
    isPaused: false,
    autopayEnabled: false,
    priorAmountMinor: 0,
  });
  await seedRows(page, ["investments"], {
    investments: [
      investment("Synthetic Long Investment · Northstar Global Equity Fund", 100_000, 125_000),
      investment("Synthetic Silver", 50_000, 75_000),
      investment("Synthetic Gold", 80_000, 70_000),
    ],
  });
}

async function seedPeopleAndHistory(page: Page) {
  await page.goto("/today/");
  const personId = crypto.randomUUID();
  const otherPersonId = crypto.randomUUID();
  const sourceTransactionId = crypto.randomUUID();
  const entries = [
    { kind: "lent", amountMinor: 10_000, note: "Synthetic money lent", localDate: "2026-12-01" },
    {
      kind: "borrowed",
      amountMinor: 8_000,
      note: "Synthetic money borrowed",
      localDate: "2026-12-02",
    },
    {
      kind: "repaymentReceived",
      amountMinor: 5_000,
      note: "Synthetic repayment received",
      localDate: "2026-12-03",
    },
    {
      kind: "repaymentMade",
      amountMinor: 3_000,
      note: "Synthetic repayment made",
      localDate: "2026-12-04",
    },
    {
      kind: "lent",
      amountMinor: 7_000,
      note: "Synthetic shared expense source",
      localDate: "2026-12-05",
      sourceTransactionId,
    },
    {
      kind: "repaymentReceived",
      amountMinor: 2_000,
      note: "Synthetic linked repayment",
      localDate: "2026-12-06",
      linkedTransactionId: crypto.randomUUID(),
    },
  ].map((entry, index) => ({
    ...base,
    id: crypto.randomUUID(),
    personId,
    occurredAt: Date.UTC(2026, 11, index + 1),
    ...entry,
  }));
  await seedRows(page, ["people", "lendingEntries"], {
    people: [
      { ...base, id: personId, name: "Synthetic Alex" },
      { ...base, id: otherPersonId, name: "Synthetic Riley" },
    ],
    lendingEntries: entries,
  });
  return { personId, sourceTransactionId };
}

async function checkNoOverflow(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
}

test.beforeEach(async () => {
  await mkdir(screenshotDir, { recursive: true });
});

test("Spending by day fills equal-height desktop grid; natural mobile heights; data/layout intact", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await completeOnboarding(page);
  await seedTransactions(page);
  await page.goto("/analyze/");
  await page.getByRole("button", { name: "Spending", exact: true }).click();

  const chartSection = page
    .getByRole("heading", { name: "Spending by day", exact: true })
    .locator("..");
  const adjacentSection = page.getByRole("heading", { name: /Spending calendar/ }).locator("..");
  await expect(chartSection).toBeVisible();
  await expect(adjacentSection).toBeVisible();

  const chartBox = await chartSection.boundingBox();
  const adjacentBox = await adjacentSection.boundingBox();
  expect(chartBox).not.toBeNull();
  expect(adjacentBox).not.toBeNull();
  expect(chartBox!.height).toBeCloseTo(adjacentBox!.height, 1);
  expect(chartBox!.height).toBeGreaterThan(242); // formerly content-height; plotting area can grow

  const titleBox = await chartSection
    .getByRole("heading", { name: "Spending by day" })
    .boundingBox();
  expect(titleBox!.y - chartBox!.y).toBeGreaterThan(14); // heading remains at top
  expect(titleBox!.y - chartBox!.y).toBeLessThan(18);
  const plotting = await chartSection.evaluate((section) => {
    const rect = (el: Element | null) => (el ? el.getBoundingClientRect() : null);
    const surface = rect(section.querySelector("svg"));
    const grid = rect(section.querySelector(".recharts-cartesian-grid"));
    const bars = [...section.querySelectorAll(".recharts-rectangle")].slice(0, 3).map(rect);
    const axisLine = rect(section.querySelector(".recharts-xAxis .recharts-cartesian-axis-line"));
    const xLabels = [...section.querySelectorAll("text")]
      .filter((el) => /\d{2}-\d{2}/.test(el.textContent ?? ""))
      .map(rect);
    return {
      surface,
      grid,
      bars,
      axisLine,
      labelsBottom: xLabels.length ? Math.max(...xLabels.map((r) => r?.bottom ?? 0)) : null,
      barClipTop: bars.every((r) => (r?.top ?? 0) >= (surface?.top ?? 0) - 0.5),
    };
  });
  expect(plotting.grid).not.toBeNull();
  expect(plotting.surface).not.toBeNull();
  expect(plotting.bars.length).toBeGreaterThan(0);
  for (const bar of plotting.bars) expect(bar!.bottom).toBeCloseTo(plotting.grid!.bottom, 0.5);
  expect(plotting.axisLine).not.toBeNull();
  expect(plotting.labelsBottom!).toBeLessThanOrEqual(plotting.surface!.bottom + 0.5);
  expect(plotting.barClipTop).toBe(true);
  expect(plotting.grid!.height).toBeGreaterThan(140); // grows vertically
  // X axis + baseline sit at chart bottom; no fixed inner 180px + empty container whitespace.
  expect(plotting.surface!.bottom).toBeLessThanOrEqual(chartBox!.y + chartBox!.height);
  await checkNoOverflow(page);
  await chartSection.screenshot({ path: `${screenshotDir}/01-spending-by-day-chart.png` });

  await page.setViewportSize({ width: 390, height: 844 });
  await checkNoOverflow(page);
  const mobileHeights = await page.evaluate(() => {
    const find = (name: string | RegExp) =>
      [...document.querySelectorAll("section")].find((s) =>
        name instanceof RegExp
          ? name.test(s.querySelector("h2")?.textContent ?? "")
          : s.querySelector("h2")?.textContent === name,
      );
    return {
      chart: find("Spending by day")?.getBoundingClientRect().height ?? 0,
      adjacent: find(/Spending calendar/)?.getBoundingClientRect().height ?? 0,
    };
  });
  expect(mobileHeights.chart).toBeGreaterThan(0);
  expect(mobileHeights.adjacent).toBeGreaterThan(0); // independent natural heights; no forced match
});

test("Investments holdings use continuous separated rows; horizontal metrics; no extra metadata", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await completeOnboarding(page);
  await seedInvestments(page);
  await page.goto("/investments/");
  const holdingName = "Synthetic Silver";
  const holding = page.locator("li").filter({ hasText: holdingName }).first();
  await expect(holding).toBeVisible();
  const list = page
    .locator("ul")
    .filter({ has: page.locator("h3") })
    .first();
  await expect(list).toHaveClass(/divide-y/);
  await expect(list).toHaveClass(/rounded-lg/); // continuous outer list, not per-row cards
  await expect(list).toHaveClass(/border/);
  const listGap = await list.evaluate(
    (el) => getComputedStyle(el).rowGap || getComputedStyle(el).gap,
  );
  expect(listGap === "normal" || listGap === "0px").toBe(true); // `normal` means no grid/flex gap

  const link = holding.locator("a").first();
  await expect(link).not.toHaveClass(/rounded-lg/);
  await expect(link).not.toHaveClass(/border/);
  await expect(link).not.toHaveClass(/bg-card/);
  await expect(link).not.toHaveClass(/space-y-3/);
  expect(await holding.evaluate((el) => getComputedStyle(el).marginTop)).toBe("0px");
  expect(await holding.evaluate((el) => getComputedStyle(el).marginBottom)).toBe("0px");

  await expect(holding.getByText("Invested", { exact: true })).toBeVisible();
  await expect(holding.getByText("Current value", { exact: true })).toBeVisible();
  await expect(holding.getByText("Returns", { exact: true })).toBeVisible();
  const identityBox = await holding.locator("h3").boundingBox();
  const metricBoxes = await holding
    .locator("dl dt")
    .evaluateAll((els) => els.map((el) => el.getBoundingClientRect().x));
  expect(metricBoxes.length).toBe(3);
  if ((await page.viewportSize())!.width >= 1280) {
    expect(Math.min(...metricBoxes)).toBeGreaterThan(identityBox!.x + identityBox!.width - 1);
  }
  for (const metric of ["Invested", "Current value", "Returns"]) {
    const box = holding.locator("dl").getByText(metric, { exact: true }).locator("..");
    const value = box.locator("dd");
    const alignment = await value.evaluate((el) => getComputedStyle(el).textAlign);
    expect(alignment).toBe("right");
    expect(await value.evaluate((el) => getComputedStyle(el).fontVariantNumeric)).toContain(
      "tabular-nums",
    );
  }
  await expect(page.locator("thead")).toHaveCount(0);
  await expect(holding.locator("img, svg, canvas")).toHaveCount(0);
  await expect(holding.getByText(/valuation|logo|badge/i)).toHaveCount(0);

  await checkNoOverflow(page);
  await list.screenshot({ path: `${screenshotDir}/02-investments-holdings.png` });
  await page.evaluate(() => document.documentElement.classList.add("dark"));
  await checkNoOverflow(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await checkNoOverflow(page);
  await page.evaluate(() => document.documentElement.classList.remove("dark"));
});

test("People rows have inline Edit + Delete; navigation intact; confirmation/edit/restrictions safe", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await completeOnboarding(page);
  await seedPeopleAndHistory(page);
  await page.goto("/lending/");
  const row = page.locator("li").filter({ hasText: "Synthetic Alex" }).first();
  await expect(row).toBeVisible();
  await expect(row.getByText("Manage person", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Manage person", { exact: true })).toHaveCount(0);
  await expect(row.locator("a").first()).toHaveAttribute("href", /\/lending\/detail\/\?id=/);

  const edit = row.getByRole("button", { name: "Edit", exact: true });
  const remove = row.getByRole("button", { name: "Delete", exact: true });
  await expect(edit).toBeVisible();
  await expect(remove).toBeVisible();
  expect(await edit.evaluate((el) => el.textContent?.trim())).toBe("");
  expect(await remove.evaluate((el) => el.textContent?.trim())).toBe("");
  expect(await edit.evaluate((el) => el.getAttribute("title"))).toBe("Edit");
  expect(await remove.evaluate((el) => el.getAttribute("title"))).toBe("Delete");
  expect(await edit.locator("svg").count()).toBe(1);
  expect(await remove.locator("svg").count()).toBe(1);
  expect(await edit.locator("svg").getAttribute("width")).not.toBeNull();
  const editBox = await edit.boundingBox();
  const deleteBox = await remove.boundingBox();
  const rowBox = await row.boundingBox();
  expect(editBox!.width).toBeCloseTo(36, 0.5);
  expect(editBox!.height).toBeCloseTo(36, 0.5);
  expect(deleteBox!.width).toBeCloseTo(36, 0.5);
  expect(deleteBox!.height).toBeCloseTo(36, 0.5);
  expect(deleteBox!.x + deleteBox!.width).toBeCloseTo(rowBox!.x + rowBox!.width - 16, 1); // row px-4
  expect(deleteBox!.x + deleteBox!.width).toBeGreaterThan(editBox!.x + editBox!.width);
  expect(deleteBox!.x - (editBox!.x + editBox!.width)).toBeCloseTo(8, 1); // shared gap-2
  // Person balance/status/identity retained.
  await expect(row).toContainText("Synthetic Alex");
  await expect(row).toContainText(/Owes you|You owe|Settled/);
  await expect(row).toContainText("6 entries");

  const beforeUrl = page.url();
  await edit.click();
  expect(page.url()).toBe(beforeUrl);
  const panel = page.getByRole("dialog", { name: "Edit person" });
  await expect(panel).toBeVisible();
  const input = panel.getByLabel("Person name");
  await expect(input).toHaveValue("Synthetic Alex");
  await input.fill("Synthetic Alex Renamed");
  await panel.getByRole("button", { name: "Save", exact: true }).click();
  await expect(panel).toHaveCount(0);
  await expect(page.getByText("Synthetic Alex Renamed", { exact: true }).first()).toBeVisible();

  const renamedRow = page.locator("li").filter({ hasText: "Synthetic Alex Renamed" }).first();
  await renamedRow.getByRole("button", { name: "Delete", exact: true }).click();
  expect(page.url()).toBe(beforeUrl);
  const confirm = page.getByRole("dialog", { name: "Delete person" });
  await expect(confirm).toBeVisible();
  await expect(confirm.getByRole("button", { name: "Confirm delete", exact: true })).toBeVisible();
  await confirm.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(confirm).toHaveCount(0);
  await expect(renamedRow).toBeVisible();

  await checkNoOverflow(page);
  await page.screenshot({ path: `${screenshotDir}/03-people-row-actions.png`, fullPage: true });
  await page.evaluate(() => document.documentElement.classList.add("dark"));
  await checkNoOverflow(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await checkNoOverflow(page);
});

test("History Together transaction-style rows; supported kinds/info/actions; restricted + ordering intact", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await completeOnboarding(page);
  const { personId } = await seedPeopleAndHistory(page);
  await page.goto(`/lending/detail/?id=${encodeURIComponent(personId)}`);
  const heading = page.getByRole("heading", { name: "History together", exact: true });
  await expect(heading).toBeVisible();
  const list = page.locator("ul").filter({ hasText: "Synthetic money lent" }).first();
  await expect(list).toHaveClass(/divide-y/);
  await expect(list).toHaveClass(/rounded-lg/);
  await expect(list).toHaveClass(/border/);
  await expect(list.locator("thead")).toHaveCount(0);

  const rows = list.locator("li");
  expect(await rows.count()).toBe(6);
  // Existing chronological ordering is ascending input here; PersonDetail receives repository order sorted desc.
  // We verify actual rendered order rather than assuming seeded order.
  const renderedDates = await rows
    .locator("span")
    .filter({ hasText: /^\d{4}-\d{2}-\d{2}$/ })
    .allTextContents();
  expect(renderedDates).toEqual([...renderedDates].sort((a, b) => b.localeCompare(a)));

  for (const label of ["Lent", "Borrowed", "Repayment received", "Repayment made"]) {
    await expect(list.getByText(label, { exact: true }).first()).toBeVisible();
  }
  await expect(list.getByText("Synthetic shared expense source", { exact: true })).toBeVisible();
  await expect(list.getByText("Synthetic repayment made", { exact: true })).toBeVisible();
  await expect(list.getByText("Synthetic money lent", { exact: true })).toBeVisible();
  await expect(list.getByText("source transaction", { exact: true })).toBeVisible();
  await expect(list.getByText("linked transaction", { exact: true })).toBeVisible();
  await expect(list.getByText("Linked shared-expense source", { exact: false })).toBeVisible();
  await expect(list.getByText("2026-12-01", { exact: true })).toBeVisible();
  const amounts = await rows.evaluateAll((els) => els.map((el) => el.textContent ?? "").join("\n"));
  expect(amounts).toContain("₹100.00");
  expect(amounts).toContain("₹50.00");

  const sourceRow = rows.filter({ hasText: "Synthetic shared expense source" });
  await expect(sourceRow.getByRole("link", { name: "Edit", exact: true })).toBeVisible();
  await expect(sourceRow.getByRole("button", { name: "Delete", exact: true })).toHaveCount(0);
  await expect(
    sourceRow.getByRole("link", { name: "source transaction", exact: true }),
  ).toHaveAttribute("href", /\/flow\/detail\/\?id=/);

  const ordinaryRow = rows.filter({ hasText: "Synthetic money lent" }).first();
  const money = ordinaryRow.locator(".money");
  expect(await money.evaluate((el) => getComputedStyle(el).textAlign)).toBe("right");
  expect(await money.evaluate((el) => getComputedStyle(el).fontVariantNumeric)).toContain(
    "tabular-nums",
  );

  // Per-entry confirmation remains available for supported rows.
  await ordinaryRow.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(
    ordinaryRow.getByRole("button", { name: "Confirm delete", exact: true }),
  ).toBeVisible();
  await ordinaryRow.getByRole("button", { name: "Cancel", exact: true }).click();

  await checkNoOverflow(page);
  await list.screenshot({ path: `${screenshotDir}/04-history-together.png` });
  await page.evaluate(() => document.documentElement.classList.add("dark"));
  await checkNoOverflow(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await checkNoOverflow(page);
});
