import { expect, test, type Page } from "@playwright/test";
import { mkdir } from "node:fs/promises";

const screenshotDir = "screenshots/enhancement-13";

async function completeOnboarding(page: Page) {
  await page.goto("/login/");
  const local = page.getByRole("button", { name: "Continue with local profile" });
  const guest = page.getByRole("button", { name: "Continue without an account" });
  await local.or(guest).first().waitFor();
  if (await local.isVisible().catch(() => false)) await local.click();
  else await guest.click();
  await expect(page).toHaveURL(/\/today\/?$/);
}

async function seedSynthetic(page: Page) {
  await page.goto("/today/");
  await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();
  return page.evaluate(async () => {
    function req<T>(request: IDBRequest<T>): Promise<T> {
      return new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    }
    const db = await req(indexedDB.open("panam"));
    const now = Date.now();
    const base = { createdAt: now, updatedAt: now, deviceId: "synthetic-enhancement-13" };
    const bankId = crypto.randomUUID();
    const cardId = crypto.randomUUID();
    const longCardName = "Synthetic Travel Rewards Credit Card · Long Name";
    const accounts = [
      { ...base, id: bankId, name: "Synthetic checking", type: "bank", balanceMinor: 500_000 },
      {
        ...base,
        id: cardId,
        name: longCardName,
        type: "creditCard",
        balanceMinor: 25_000,
        creditLimitMinor: 100_000,
        statementDay: 12,
        dueDay: 5,
        network: "visa",
      },
      {
        ...base,
        id: crypto.randomUUID(),
        name: "Synthetic Zero Card",
        type: "creditCard",
        balanceMinor: 0,
        creditLimitMinor: 0,
      },
      {
        ...base,
        id: crypto.randomUUID(),
        name: "Synthetic Unknown Card",
        type: "creditCard",
        balanceMinor: 0,
      },
    ];
    const transactions = [] as Record<string, unknown>[];
    const today = new Date();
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
        accountId: bankId,
        isSplit: false,
        isLendingRepayment: false,
        isCardPaymentSettlement: false,
      });
    }
    transactions.push({
      ...base,
      id: crypto.randomUUID(),
      amountMinor: 4_500,
      occurredAt: now,
      localDate: today.toISOString().slice(0, 10),
      note: "Synthetic card purchase",
      type: "expense",
      accountId: cardId,
      isSplit: false,
      isLendingRepayment: false,
      isCardPaymentSettlement: false,
    });
    const investments = [
      {
        ...base,
        id: crypto.randomUUID(),
        instrumentType: "mutualFund",
        name: "Synthetic Long Investment Name · Northstar Global Equity Fund",
        amountMinor: 100_000,
        currentValueMinor: 125_000,
        date: "2026-01-01",
        note: "",
        isRecurring: false,
        isActive: true,
        isPaused: false,
        autopayEnabled: false,
        priorAmountMinor: 0,
      },
      {
        ...base,
        id: crypto.randomUUID(),
        instrumentType: "silver",
        name: "Synthetic Silver",
        amountMinor: 50_000,
        currentValueMinor: 75_000,
        date: "2026-01-01",
        note: "",
        isRecurring: false,
        isActive: true,
        isPaused: false,
        autopayEnabled: false,
        priorAmountMinor: 0,
      },
      {
        ...base,
        id: crypto.randomUUID(),
        instrumentType: "gold",
        name: "Synthetic Gold",
        amountMinor: 80_000,
        currentValueMinor: 70_000,
        date: "2026-01-01",
        note: "",
        isRecurring: false,
        isActive: true,
        isPaused: false,
        autopayEnabled: false,
        priorAmountMinor: 0,
      },
    ];
    const tx = db.transaction(["accounts", "transactions", "investments"], "readwrite");
    for (const account of accounts) tx.objectStore("accounts").put(account);
    for (const transaction of transactions) tx.objectStore("transactions").put(transaction);
    for (const investment of investments) tx.objectStore("investments").put(investment);
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
    db.close();
    return { cardId };
  });
}

async function expectIntegratedTabs(root: ReturnType<Page["locator"]>, labels?: readonly string[]) {
  await expect(root).toBeVisible();
  if (labels) {
    const actual = await root.locator("nav button, nav a").allTextContents();
    expect(actual.map((text) => text.trim())).toEqual([...labels]);
  }
  const separator = root.locator('[data-slot="tabs-separator"]');
  const active = root.locator('[data-slot="active-tab-indicator"]');
  await expect(active).toHaveCount(1);
  const separatorBox = await separator.boundingBox();
  const activeBox = await active.boundingBox();
  expect(separatorBox).not.toBeNull();
  expect(activeBox).not.toBeNull();
  expect(separatorBox!.height).toBeCloseTo(1, 0.5);
  expect(activeBox!.height).toBeCloseTo(4, 0.5);
  expect(activeBox!.y + activeBox!.height).toBeCloseTo(separatorBox!.y + separatorBox!.height, 0.5);
  expect(activeBox!.y + activeBox!.height).toBeCloseTo(separatorBox!.y + separatorBox!.height, 0.5);
  expect(activeBox!.y).toBeCloseTo(separatorBox!.y + separatorBox!.height - 4, 0.5);
  // No rounded ends or selected background fill.
  const activeStyles = await active.evaluate((el) => {
    const style = getComputedStyle(el);
    return { radius: style.borderRadius, background: style.backgroundColor };
  });
  expect(activeStyles.radius).toBe("0px");
  const selectedButton = root
    .locator('button[aria-pressed="true"], a[aria-current="page"]')
    .first();
  const selectedBackground = await selectedButton.evaluate(
    (el) => getComputedStyle(el).backgroundColor,
  );
  expect(selectedBackground === "transparent" || selectedBackground === "rgba(0, 0, 0, 0)").toBe(
    true,
  );

  const nav = root.locator("nav");
  const navBox = await nav.boundingBox();
  const tabs = nav.locator("button, a");
  const count = await tabs.count();
  const first = await tabs.nth(0).boundingBox();
  const last = await tabs.nth(count - 1).boundingBox();
  expect(navBox).not.toBeNull();
  expect(first).not.toBeNull();
  expect(last).not.toBeNull();
  const pageWidth = await pageViewportWidth(root);
  if (pageWidth >= 640 && navBox!.width + 1 >= first!.width + last!.width) {
    // On centered, unscrolled layouts the first/last tab bounds share the container midpoint.
    const tabSpanMidpoint = (first!.x + last!.x + last!.width) / 2;
    expect(tabSpanMidpoint).toBeCloseTo(navBox!.x + navBox!.width / 2, 1);
  }

  // Capture layout before/after switching when there are at least two in-page tabs.
  const inPageTabs = root.locator("button");
  if ((await inPageTabs.count()) >= 2) {
    const before = await tabs.evaluateAll((els) =>
      els.map((el) => {
        const r = el.getBoundingClientRect();
        return [r.x, r.y, r.width, r.height];
      }),
    );
    await inPageTabs.nth(1).click();
    const after = await tabs.evaluateAll((els) =>
      els.map((el) => {
        const r = el.getBoundingClientRect();
        return [r.x, r.y, r.width, r.height];
      }),
    );
    expect(after).toEqual(before);
  }
}

async function pageViewportWidth(root: ReturnType<Page["locator"]>) {
  return root.evaluate(() => window.innerWidth);
}

async function iconState(page: Page, target: ReturnType<Page["locator"]>) {
  const icon = target.locator("svg").first();
  const containerBox = await target.boundingBox();
  const iconBox = await icon.boundingBox();
  expect(containerBox).not.toBeNull();
  expect(iconBox).not.toBeNull();
  const centerX = containerBox!.x + containerBox!.width / 2;
  const centerY = containerBox!.y + containerBox!.height / 2;
  expect(iconBox!.x + iconBox!.width / 2).toBeCloseTo(centerX, 0.5);
  expect(iconBox!.y + iconBox!.height / 2).toBeCloseTo(centerY, 0.5);
  return { containerBox: containerBox!, iconBox: iconBox! };
}

test.beforeEach(async () => {
  await mkdir(screenshotDir, { recursive: true });
});

test("collapsed sidebar separators and stable centered icons; expanded headings preserved", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await completeOnboarding(page);
  await page.evaluate(() => localStorage.setItem("panam:sidebar-collapsed", "0"));
  await page.goto("/today/");
  const aside = page.locator("aside").first();
  await expect(aside.locator("p").filter({ hasText: /^Workspace$/ })).toBeVisible();
  await expect(aside.locator("p").filter({ hasText: /^Manage$/ })).toBeVisible();
  await expect(aside.locator("p").filter({ hasText: /^Settings$/ })).toBeVisible();
  await expect(aside.getByRole("separator")).toHaveCount(0);
  await page.screenshot({ path: `${screenshotDir}/01-expanded-sidebar.png`, fullPage: true });

  await page.getByRole("button", { name: "Collapse sidebar" }).click();
  await expect(aside.locator("p").filter({ hasText: /^Workspace$/ })).toHaveCount(0);
  await expect(aside.locator("p").filter({ hasText: /^Manage$/ })).toHaveCount(0);
  await expect(aside.locator("p").filter({ hasText: /^Settings$/ })).toHaveCount(0);
  await expect(aside.locator("p").filter({ hasText: /^(Workspace|Manage|Settings)$/ })).toHaveCount(
    0,
  );
  await expect(aside.getByRole("separator")).toHaveCount(3);
  const separatorStyles = await aside
    .getByRole("separator")
    .first()
    .evaluate((el) => {
      const style = getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      return {
        height: rect.height,
        marginLeft: style.marginLeft,
        marginRight: style.marginRight,
        background: style.backgroundColor,
        backgroundImage: style.backgroundImage,
      };
    });
  expect(separatorStyles.height).toBeCloseTo(1, 0.5);
  expect(Number.parseFloat(separatorStyles.marginLeft)).toBeGreaterThan(0);
  expect(Number.parseFloat(separatorStyles.marginRight)).toBeGreaterThan(0);

  const target = aside.locator('nav[aria-label="Workspace"] a').first();
  await expect(target).toHaveAttribute("title", /Overview/);
  await expect(target).toHaveAttribute("aria-current", "page");
  const resting = await iconState(page, target);
  expect(resting.containerBox.width).toBeCloseTo(36, 0.5);
  expect(resting.containerBox.height).toBeCloseTo(36, 0.5);
  expect(resting.iconBox.width).toBeCloseTo(16, 0.5);
  expect(resting.iconBox.height).toBeCloseTo(16, 0.5);
  const restingStyles = await target.evaluate((el) => {
    const style = getComputedStyle(el);
    return {
      padding: [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft],
      radius: style.borderRadius,
    };
  });
  expect(restingStyles.padding).toEqual(["0px", "0px", "0px", "0px"]);
  expect(restingStyles.radius).toBe("8px");

  await target.hover();
  const hovered = await iconState(page, target);
  await target.focus();
  const focused = await iconState(page, target);
  await page.mouse.down();
  const pressed = await iconState(page, target);
  await page.mouse.up();
  for (const state of [hovered, focused, pressed]) {
    expect(state.containerBox).toEqual(resting.containerBox);
    expect(state.iconBox).toEqual(resting.iconBox);
  }

  const more = aside.getByRole("button", { name: "More destinations" });
  await expect(more).toHaveAttribute("title", "More destinations");
  await iconState(page, more);
  await more.click();
  await expect(page.getByRole("heading", { name: "Destinations", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Close", exact: true }).last().click();
  const plus = aside.getByRole("button", { name: "Add transaction" });
  await expect(plus).toHaveAttribute("title", "Add transaction");
  await iconState(page, plus);
  await plus.click();
  await expect(page.getByRole("heading", { name: "Add transaction" }).last()).toBeVisible();
  await page.keyboard.press("Escape");
  // Close ContextPanel's explicit close control if Escape is not supported.
  const close = page.getByRole("button", { name: /close/i }).last();
  if (await close.isVisible().catch(() => false)) await close.click();

  await page.screenshot({ path: `${screenshotDir}/02-collapsed-sidebar.png`, fullPage: true });
  await page.getByRole("button", { name: "Expand sidebar" }).click();
  await expect(aside.locator("p").filter({ hasText: /^Workspace$/ })).toBeVisible();
  await expect(aside.getByRole("separator")).toHaveCount(0);
  await page.reload();
  await expect(aside.locator("p").filter({ hasText: /^Workspace$/ })).toBeVisible(); // expanded state restored for this check; persistence checked separately below
});

test("sidebar preference persists", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await completeOnboarding(page);
  await page.getByRole("button", { name: "Collapse sidebar" }).click();
  await page.reload();
  await expect(page.getByRole("button", { name: "Expand sidebar" })).toBeVisible();
});

test("Overview investments matches card styling; Investments page refined holdings + allocation", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await completeOnboarding(page);
  await seedSynthetic(page);
  await page.goto("/today/");
  const investmentsSection = page.locator("aside section").filter({
    has: page.getByRole("heading", { name: "Investments", exact: true }),
  });
  await expect(investmentsSection).toBeVisible();
  const styles = await investmentsSection.evaluate((el) => {
    const style = getComputedStyle(el);
    return {
      background: style.backgroundColor,
      borderWidth: style.borderTopWidth,
      radius: style.borderRadius,
      padding: style.paddingTop,
    };
  });
  const otherStyles = await page
    .locator("aside section")
    .filter({ hasText: "Recent activity" })
    .evaluate((el) => {
      const style = getComputedStyle(el);
      return {
        background: style.backgroundColor,
        borderWidth: style.borderTopWidth,
        radius: style.borderRadius,
        padding: style.paddingTop,
      };
    });
  expect(styles.background).toBe(otherStyles.background);
  expect(styles.borderWidth).toBe(otherStyles.borderWidth);
  expect(styles.radius).toBe(otherStyles.radius);
  expect(styles.padding).toBe(otherStyles.padding);
  await investmentsSection.screenshot({ path: `${screenshotDir}/03-overview-investments.png` });

  await page.goto("/investments/");
  await expect(page.getByRole("heading", { name: "Investments", exact: true })).toBeVisible();
  await expect(page.locator("body")).not.toContainText("NaN");
  const holding = page.locator("li").filter({ hasText: "Synthetic Silver" }).first();
  await expect(holding.getByText("Invested", { exact: true })).toBeVisible();
  await expect(holding.getByText("Current value", { exact: true })).toBeVisible();
  await expect(holding.getByText("Returns", { exact: true })).toBeVisible();
  const identityBox = await holding.locator("h3").boundingBox();
  const metricBoxes = await holding
    .locator("dl dt")
    .evaluateAll((els) => els.map((el) => el.getBoundingClientRect().x));
  expect(identityBox).not.toBeNull();
  expect(metricBoxes.length).toBe(3);
  expect(Math.min(...metricBoxes)).toBeGreaterThan(identityBox!.x + identityBox!.width - 1);
  // No logos/artwork, color dots, valuation metadata, shared table headers, or extra allocation metadata.
  await expect(holding.locator("img, svg, canvas")).toHaveCount(0);
  await expect(page.locator("thead")).toHaveCount(0);
  await expect(holding.getByText(/valuation|logo|badge/i)).toHaveCount(0);

  const allocation = page.locator("aside").filter({ hasText: "Portfolio allocation" }).last();
  const entries = allocation.locator("li");
  await expect(entries.first()).toBeVisible();
  const entry = entries.first();
  expect(await entry.locator("span").count()).toBe(3); // indicator, name, percentage
  const nameBox = await entry.locator("span").nth(1).boundingBox();
  const pctBox = await entry.locator("span").nth(2).boundingBox();
  expect(nameBox).not.toBeNull();
  expect(pctBox).not.toBeNull();
  expect(pctBox!.x).toBeGreaterThan(nameBox!.x);
  const percentageStyles = await entry
    .locator("span")
    .nth(2)
    .evaluate((el) => {
      const style = getComputedStyle(el);
      return { fontVariantNumeric: style.fontVariantNumeric, textAlign: style.textAlign };
    });
  expect(percentageStyles.fontVariantNumeric).toContain("tabular-nums");
  expect(percentageStyles.textAlign).toBe("right");
  await page.screenshot({ path: `${screenshotDir}/04-investments-page.png`, fullPage: true });
});

test("Analyse shared tabs, corrected Spending by day, toolbar sizing + date position, Monthly Replay, Outlook", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await completeOnboarding(page);
  await seedSynthetic(page);
  await page.goto("/analyze/");
  await expect(
    page.getByRole("heading", { name: "Insights", exact: true, level: 1 }),
  ).toBeVisible();
  const reportTabs = page
    .locator('[data-slot="content-tabs"]')
    .filter({ has: page.locator('nav[aria-label="Report views"]') });
  await expectIntegratedTabs(reportTabs, [
    "Spending",
    "Breakdowns",
    "Balance",
    "Planning",
    "Outlook",
  ]);
  // expectIntegratedTabs toggles selection; return to Spending for chart checks.
  await reportTabs.getByRole("button", { name: "Spending", exact: true }).click();

  const monthlyReplay = page.getByRole("link", { name: "Monthly Replay", exact: true });
  const replayStyles = await monthlyReplay.evaluate((el) => {
    const style = getComputedStyle(el);
    return { background: style.backgroundColor, color: style.color, radius: style.borderRadius };
  });
  expect(
    replayStyles.background === "transparent" || replayStyles.background === "rgba(0, 0, 0, 0)",
  ).toBe(false);
  expect(replayStyles.background).not.toBe(replayStyles.color);
  await expect(monthlyReplay).toHaveAttribute("href", /\/replay\/?$/);
  await expect(page.getByRole("link", { name: /Outlook →/ })).toHaveCount(0);

  const chartTitle = page.getByRole("heading", { name: "Spending by day", exact: true });
  const chartSection = chartTitle.locator("..");
  const chart = chartSection.locator(".recharts-responsive-container");
  await expect(chart).toBeVisible();
  const chartBox = await chart.boundingBox();
  expect(chartBox!.height).toBeGreaterThan(120);
  const layout = await chartSection.evaluate((section) => {
    const surface = section.querySelector("svg");
    const grid = section.querySelector(".recharts-cartesian-grid");
    const axisLine = section.querySelector(".recharts-cartesian-axis-line");
    const bars = [...section.querySelectorAll(".recharts-rectangle")];
    const labels = [...section.querySelectorAll("text")].filter((el) =>
      /\d{2}-\d{2}/.test(el.textContent ?? ""),
    );
    const rect = (el: Element | null) => (el ? el.getBoundingClientRect() : null);
    const surfaceRect = rect(surface);
    const gridRect = rect(grid);
    const axisRectAttr = axisLine
      ? {
          x1: Number(axisLine.getAttribute("x1")),
          x2: Number(axisLine.getAttribute("x2")),
          y1: Number(axisLine.getAttribute("y1")),
        }
      : null;
    return {
      surface: surfaceRect
        ? { top: surfaceRect.top, bottom: surfaceRect.bottom, height: surfaceRect.height }
        : null,
      gridBottom: gridRect?.bottom ?? null,
      barsBottoms: bars.slice(0, 3).map((el) => el.getBoundingClientRect().bottom),
      barClipTop: bars.every(
        (el) => el.getBoundingClientRect().top >= (surfaceRect?.top ?? 0) - 0.5,
      ),
      labelsBottom: labels.length
        ? Math.max(...labels.map((el) => el.getBoundingClientRect().bottom))
        : null,
      labelsRight: labels.length
        ? Math.max(...labels.map((el) => el.getBoundingClientRect().right))
        : null,
      surfaceRight: surfaceRect?.right ?? null,
      axisLine: axisRectAttr,
    };
  });
  expect(layout.gridBottom).not.toBeNull();
  expect(layout.barsBottoms.length).toBeGreaterThan(0);
  for (const bottom of layout.barsBottoms) expect(bottom).toBeCloseTo(layout.gridBottom!, 0.5);
  expect(layout.labelsBottom!).toBeLessThanOrEqual(layout.surface!.bottom + 0.5);
  expect(layout.labelsRight!).toBeLessThanOrEqual(layout.surfaceRight! + 0.5);
  expect(layout.barClipTop).toBe(true);
  // Tooltips remain rendered and are not clipped by chart/container overflow.
  const firstBar = chart.locator(".recharts-rectangle").first();
  await firstBar.hover();
  const tooltip = chart.locator(".recharts-tooltip-wrapper");
  await expect(tooltip).toHaveCSS("visibility", "visible");
  const tooltipBox = await tooltip.boundingBox();
  expect(tooltipBox).not.toBeNull();
  expect(tooltipBox!.x).toBeGreaterThanOrEqual(-1);
  expect(tooltipBox!.x + tooltipBox!.width).toBeLessThanOrEqual(page.viewportSize()!.width + 1);

  const toolbar = page.getByLabel("Reference date", { exact: true }).locator("..");
  // The Analyse page also has calendar Previous/Next/Today; scope to the date-navigation group.
  const dateNav = page.getByLabel("Date navigation", { exact: true });
  const scopedControls = [
    page.getByLabel("Reporting period"),
    page.getByLabel("Reference date"),
    page.getByLabel("Filter accounts"),
    dateNav.getByRole("button", { name: "Previous", exact: true }),
    dateNav.getByRole("button", { name: "Next", exact: true }),
    dateNav.getByRole("button", { name: "Today", exact: true }),
  ];
  const heights: number[] = [];
  for (const control of scopedControls) {
    const box = await control.boundingBox();
    expect(box).not.toBeNull();
    heights.push(box!.height);
  }
  expect(Math.max(...heights) - Math.min(...heights)).toBeLessThanOrEqual(1);
  const toolbarBox = await toolbar.boundingBox();
  const dateNavBox = await dateNav.boundingBox();
  expect(toolbarBox).not.toBeNull();
  expect(dateNavBox).not.toBeNull();
  expect(dateNavBox!.x + dateNavBox!.width).toBeCloseTo(toolbarBox!.x + toolbarBox!.width, 1);
  expect(dateNavBox!.y).toBeCloseTo(toolbarBox!.y, 1); // first-row alignment when unwrapped
  await page.screenshot({ path: `${screenshotDir}/05-analyse-spending.png`, fullPage: true });

  await reportTabs.getByRole("button", { name: "Outlook", exact: true }).click();
  await expect(reportTabs.getByRole("button", { name: "Outlook", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(reportTabs.locator('[data-slot="active-tab-indicator"]')).toHaveCount(1);
  await expect(page.getByRole("heading", { name: "Financial outlook", exact: true })).toHaveCount(
    0,
  ); // Analyse page header remains the only header
  await expect(
    page.getByRole("heading", { name: "Insights", exact: true, level: 1 }),
  ).toBeVisible();
  await expect(page.getByLabel("Schedule type")).toBeVisible();
  await expect(page.getByLabel("Projection month")).toBeVisible();
  await expect(page.getByRole("button", { name: "Clear filters" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Monthly Replay", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Spending by day" })).toHaveCount(0);
  await page.screenshot({ path: `${screenshotDir}/06-analyse-outlook.png`, fullPage: true });

  // Existing standalone destination remains available.
  await page.goto("/future/");
  await expect(page.getByRole("heading", { name: "Financial outlook", exact: true })).toBeVisible();
});

test("shared underline tabs applied to CommitmentNav and Settings without changing non-tab selectors", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await completeOnboarding(page);

  await page.goto("/recurring/");
  const commitmentTabs = page
    .locator('[data-slot="content-tabs"]')
    .filter({ has: page.locator('nav[aria-label="Commitments"]') });
  await expectIntegratedTabs(commitmentTabs, ["Recurring", "Loans", "EMIs", "All dues"]);
  await expect(
    commitmentTabs.getByRole("link", { name: "Recurring", exact: true }),
  ).toHaveAttribute("aria-current", "page");

  await page.goto("/settings/");
  const settingsTabs = page
    .locator('[data-slot="content-tabs"]')
    .filter({ has: page.locator('nav[aria-label="Settings groups"]') });
  await expectIntegratedTabs(settingsTabs, [
    "Preferences",
    "Money & accounts",
    "Organization",
    "Automation",
    "Connections",
    "Data & backup",
    "Security",
    "Profile",
  ]);
});

test("Credit Cards summary + detail consistency; shared card tabs", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await completeOnboarding(page);
  const { cardId } = await seedSynthetic(page);
  await page.goto("/cards/");
  await expect(page.getByRole("heading", { name: "Credit cards", exact: true })).toBeVisible();
  await expect(page.getByText("Total credit limit", { exact: false }).first()).toBeVisible();
  await expect(
    page.getByText("Overall credit utilisation", { exact: false }).first(),
  ).toBeVisible();
  await expect(page.getByText("Total card debt", { exact: true })).toBeVisible();
  await expect(page.getByText("Credit accounts", { exact: true })).toBeVisible();
  await expect(page.locator("body")).not.toContainText("NaN");
  await expect(page.locator("body")).not.toContainText("Infinity");
  await expect(page.locator("body")).toContainText("incomplete");
  await page.screenshot({ path: `${screenshotDir}/07-credit-cards-summary.png`, fullPage: true });

  await page.goto(`/cards/detail/?id=${encodeURIComponent(cardId)}`);
  await expect(page.getByRole("heading", { name: /Synthetic Travel Rewards/ })).toBeVisible();
  await expect(page.locator("section").first()).toHaveClass(/w-full/);
  const back = page.getByRole("link", { name: "Back to credit cards" });
  await expect(back).toBeVisible();
  const backBox = await back.boundingBox();
  const titleBox = await page
    .getByRole("heading", { name: /Synthetic Travel Rewards/ })
    .boundingBox();
  expect(backBox).not.toBeNull();
  expect(titleBox).not.toBeNull();
  expect(backBox!.x + backBox!.width).toBeLessThanOrEqual(titleBox!.x + 1);
  expect(backBox!.y + backBox!.height / 2).toBeCloseTo(titleBox!.y + titleBox!.height / 2, 1);
  await expect(page.locator('[data-slot="payment-identity"], img, svg').first()).toBeVisible();

  const cardTabs = page
    .locator('[data-slot="content-tabs"]')
    .filter({ has: page.locator('nav[aria-label="Card activity"]') });
  await expectIntegratedTabs(cardTabs, ["Payments", "Transactions", "EMIs", "Fees & limits"]);
  // Return to a known view after layout test.
  await cardTabs.getByRole("button", { name: "Payments", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Payment history" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Record payment", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Edit card", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Statement cycle" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Reverse payment" })).toHaveCount(0); // no synthetic payments; workflow remains rendered when payments exist

  await cardTabs.getByRole("button", { name: "Transactions", exact: true }).click();
  await expect(page.getByText("Synthetic card purchase", { exact: true }).first()).toBeVisible();
  await cardTabs.getByRole("button", { name: "EMIs", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Associated EMIs" })).toBeVisible();
  await expect(page.getByRole("link", { name: "New EMI" })).toBeVisible();
  await expect(page.getByText("No EMIs.", { exact: true })).toBeVisible();
  await cardTabs.getByRole("button", { name: "Fees & limits", exact: true }).click();
  await expect(page.getByText("Credit limit", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("Annual fee", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Fee-waiver progress" })).toHaveCount(0); // not fabricated when unsupported
  await page.screenshot({ path: `${screenshotDir}/08-credit-card-detail.png`, fullPage: true });
});

test("responsive + dark + mobile layouts without page-level horizontal overflow", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await completeOnboarding(page);
  await seedSynthetic(page);
  await page.evaluate(() => document.documentElement.classList.add("dark"));

  async function checkNoOverflow(path: string, screenshot: string) {
    await page.goto(path);
    await page.waitForLoadState("networkidle").catch(() => undefined);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(1);
    await page.screenshot({ path: `${screenshotDir}/${screenshot}`, fullPage: true });
  }

  await checkNoOverflow("/investments/", "09-mobile-dark-investments.png");
  await checkNoOverflow("/analyze/", "10-mobile-dark-analyse-spending.png");
  await checkNoOverflow("/cards/", "11-mobile-dark-credit-cards.png");

  // Credit detail on mobile + dark.
  const seededCard = await page.evaluate(async () => {
    function req<T>(request: IDBRequest<T>): Promise<T> {
      return new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    }
    const db = await req(indexedDB.open("panam"));
    const tx = db.transaction("accounts", "readonly");
    const accounts = (await req(tx.objectStore("accounts").getAll())) as {
      id: string;
      type: string;
    }[];
    db.close();
    return accounts.find((a) => a.type === "creditCard")?.id ?? "";
  });
  await checkNoOverflow(
    `/cards/detail/?id=${encodeURIComponent(seededCard)}`,
    "12-mobile-dark-credit-card-detail.png",
  );
});
