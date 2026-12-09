import { expect, test, type Page } from "@playwright/test";
import { mkdir } from "node:fs/promises";

const screenshotDir = "screenshots/enhancement-14";

async function completeOnboarding(page: Page) {
  await page.goto("/login/");
  const local = page.getByRole("button", { name: "Continue with local profile" });
  const guest = page.getByRole("button", { name: "Continue without an account" });
  await local.or(guest).first().waitFor();
  if (await local.isVisible().catch(() => false)) await local.click();
  else await guest.click();
  await expect(page).toHaveURL(/\/today\/?$/);
}

function kolkataToday(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

async function seedProfileSynthetic(page: Page) {
  const today = kolkataToday();
  await page.goto("/today/");
  await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();
  await page.evaluate(async (todayLocal) => {
    function request<T>(req: IDBRequest<T>): Promise<T> {
      return new Promise((resolve, reject) => {
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    }
    const db = await request(indexedDB.open("panam"));
    const now = Date.now();
    const base = { createdAt: now, updatedAt: now, deviceId: "synthetic-enhancement-14" };
    const transactions = [
      { amountMinor: 10_000, type: "expense", categoryId: "synthetic-cat-1" },
      { amountMinor: 4_000, type: "expense", categoryId: "synthetic-cat-2" },
      { amountMinor: 1_000, type: "refund", categoryId: "synthetic-cat-1" },
      { amountMinor: 50_000, type: "income", categoryId: "synthetic-cat-1" },
      { amountMinor: 99_999, type: "selfTransfer", categoryId: "synthetic-cat-1" },
      { amountMinor: 99_999, type: "expense", isCardPaymentSettlement: true },
      {
        amountMinor: 8_000,
        type: "expense",
        isSplit: true,
        myPortionMinor: 2_000,
        categoryId: "synthetic-cat-2",
      },
    ].map((extra, index) => ({
      ...base,
      id: crypto.randomUUID(),
      occurredAt: now + index,
      localDate: todayLocal,
      note: `Synthetic profile ${index}`,
      isSplit: false,
      isLendingRepayment: false,
      isCardPaymentSettlement: false,
      ...extra,
    }));
    const categories = [
      { id: "synthetic-cat-1", name: "Synthetic Category One" },
      { id: "synthetic-cat-2", name: "Synthetic Category Two" },
    ].map(({ id, name }) => ({
      ...base,
      id,
      name,
      icon: "circle",
      isPreset: false,
      colorIndex: 1,
      groupName: "Synthetic",
    }));
    const tx = db.transaction(["transactions", "categories"], "readwrite");
    for (const transaction of transactions) tx.objectStore("transactions").put(transaction);
    for (const category of categories) tx.objectStore("categories").put(category);
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  }, today);
}

async function seedCategories(page: Page) {
  await page.evaluate(async () => {
    function request<T>(req: IDBRequest<T>): Promise<T> {
      return new Promise((resolve, reject) => {
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    }
    const db = await request(indexedDB.open("panam"));
    const now = Date.now();
    const tx = db.transaction("categories", "readwrite");
    for (let i = 1; i <= 12; i += 1) {
      tx.objectStore("categories").put({
        id: `synthetic-category-${i}`,
        name: `Synthetic Category ${i} With An Extremely Long Category Name`,
        icon: "circle",
        isPreset: false,
        colorIndex: i,
        groupName: "Synthetic group",
        createdAt: now,
        updatedAt: now,
        deviceId: "synthetic-enhancement-14",
      });
    }
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  });
}

async function gridColumnCount(root: Page, groupName: string): Promise<number> {
  const grid = root.getByRole("region", { name: groupName, exact: true }).locator("ul").first();
  await expect(grid).toBeVisible();
  const columns = await grid.evaluate((el) =>
    getComputedStyle(el).gridTemplateColumns.split(" ").filter(Boolean),
  );
  return columns.length;
}

test.beforeEach(async () => {
  await mkdir(screenshotDir, { recursive: true });
});

test("01 shared ContentTabs left-aligned; separator/indicator geometry; scroll; keyboard", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await completeOnboarding(page);
  await page.goto("/analyze/");
  await expect(
    page.getByRole("heading", { name: "Insights", exact: true, level: 1 }),
  ).toBeVisible();
  const tabs = page
    .locator('[data-slot="content-tabs"]')
    .filter({ has: page.locator('nav[aria-label="Report views"]') });
  await expect(tabs).toBeVisible();
  const nav = tabs.locator("nav");
  const separator = tabs.locator('[data-slot="tabs-separator"]');
  const active = tabs.locator('[data-slot="active-tab-indicator"]');
  await expect(active).toHaveCount(1);
  const firstTab = nav.locator("button, a").first();
  const navBox = (await nav.boundingBox())!;
  const firstBox = (await firstTab.boundingBox())!;
  const separatorBox = (await separator.boundingBox())!;
  const activeBox = (await active.boundingBox())!;
  expect(firstBox.x).toBeCloseTo(navBox.x, 1);
  expect(separatorBox.x).toBeCloseTo(navBox.x, 1);
  expect(separatorBox.width).toBeCloseTo(navBox.width, 1);
  expect(separatorBox.height).toBeCloseTo(1, 0.5);
  expect(activeBox.height).toBeCloseTo(4, 0.5);
  expect(activeBox.y + activeBox.height).toBeCloseTo(separatorBox.y + separatorBox.height, 0.5);
  expect(activeBox.y).toBeCloseTo(separatorBox.y + separatorBox.height - 4, 0.5);
  // No selected background fill.
  const selected = nav.locator('button[aria-pressed="true"], a[aria-current="page"]').first();
  const selectedBg = await selected.evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(selectedBg === "transparent" || selectedBg === "rgba(0, 0, 0, 0)").toBe(true);
  // No layout shift on selection.
  const before = await nav.locator("button, a").evaluateAll((els) =>
    els.map((el) => {
      const r = el.getBoundingClientRect();
      return [r.x, r.y, r.width, r.height];
    }),
  );
  await nav.getByRole("button", { name: "Breakdowns", exact: true }).click();
  const after = await nav.locator("button, a").evaluateAll((els) =>
    els.map((el) => {
      const r = el.getBoundingClientRect();
      return [r.x, r.y, r.width, r.height];
    }),
  );
  expect(after).toEqual(before);
  // Keyboard + responsive horizontal scrolling.
  await nav.getByRole("button", { name: "Spending", exact: true }).focus();
  await page.keyboard.press("Tab");
  await expect(nav.getByRole("button", { name: "Breakdowns", exact: true })).toBeFocused();
  await page.screenshot({
    path: `${screenshotDir}/01-left-aligned-analyse-tabs.png`,
    fullPage: true,
  });

  await page.setViewportSize({ width: 390, height: 844 });
  await nav.getByRole("button", { name: "Spending", exact: true }).click();
  const scrollable = await nav.evaluate((el) => el.scrollWidth > el.clientWidth + 1);
  if (scrollable) {
    await nav.evaluate((el) => {
      el.scrollLeft = 200;
    });
    expect(await nav.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
  }
});

test("02 responsive Categories up to five columns; expanded/collapsed; long names; no overflow", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await completeOnboarding(page);
  await seedCategories(page);
  await page.evaluate(() => localStorage.setItem("panam:sidebar-collapsed", "0"));
  await page.goto("/settings/categories/");
  await expect(
    page.getByRole("heading", { name: "Categories", exact: true, level: 1 }),
  ).toBeVisible();
  await expect(
    page.getByRole("region", { name: "Synthetic group", exact: true }).getByRole("link", {
      name: /Synthetic Category 1 With/,
    }),
  ).toBeVisible();

  expect(await gridColumnCount(page, "Synthetic group")).toBe(5);
  await page.screenshot({
    path: `${screenshotDir}/02-categories-five-columns-laptop.png`,
    fullPage: true,
  });

  // Long names truncate visually but retain full accessible labels; actions + nav intact.
  const longLink = page.getByRole("link", {
    name: "Synthetic Category 1 With An Extremely Long Category Name",
    exact: true,
  });
  await expect(longLink).toBeVisible();
  const nameSpan = longLink.locator("span.truncate");
  expect(await nameSpan.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  expect(await nameSpan.getAttribute("title")).toBe(
    "Synthetic Category 1 With An Extremely Long Category Name",
  );
  await expect(
    page.getByRole("button", {
      name: "Actions for Synthetic Category 1 With An Extremely Long Category Name",
    }),
  ).toBeVisible();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
  ).toBe(true);

  // Collapsed sidebar uses actual container width, not a viewport-only breakpoint.
  await page.getByRole("button", { name: "Collapse sidebar" }).click();
  await expect.poll(async () => gridColumnCount(page, "Synthetic group")).toBe(5);
  expect(await gridColumnCount(page, "Synthetic group")).toBe(5);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
  ).toBe(true);

  await page.getByRole("button", { name: "Expand sidebar" }).click();

  // Compact desktop / tablet / mobile reductions.
  await page.setViewportSize({ width: 1180, height: 900 });
  const compactColumns = await gridColumnCount(page, "Synthetic group");
  expect(compactColumns).toBeGreaterThanOrEqual(3);
  expect(compactColumns).toBeLessThanOrEqual(4);

  await page.setViewportSize({ width: 768, height: 900 });
  const tabletColumns = await gridColumnCount(page, "Synthetic group");
  expect(tabletColumns).toBeGreaterThanOrEqual(3);
  expect(tabletColumns).toBeLessThanOrEqual(4);

  await page.setViewportSize({ width: 390, height: 844 });
  const mobileColumns = await gridColumnCount(page, "Synthetic group");
  expect(mobileColumns === 1 || mobileColumns === 2).toBe(true);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
  ).toBe(true);

  // Add/edit/delete + detail destinations remain rendered.
  await expect(page.getByRole("button", { name: "Add category" })).toBeVisible();
  await expect(
    longLink.or(page.getByRole("link", { name: /Synthetic Category/ }).first()),
  ).toBeVisible();
});

test("03 top navigation profile avatar + dropdown; fallback; destinations; sign out; no false sync", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await completeOnboarding(page);
  await page.goto("/today/");
  const trigger = page.getByRole("button", { name: "Open profile menu" });
  await expect(trigger).toBeVisible();
  const triggerBox = (await trigger.boundingBox())!;
  expect(triggerBox.width).toBeCloseTo(36, 0.5);
  expect(triggerBox.height).toBeCloseTo(36, 0.5);
  // Far right of top navigation, preserving existing controls.
  const themeBox = (await page.getByRole("button", { name: "Toggle color theme" }).boundingBox())!;
  expect(triggerBox.x).toBeGreaterThan(themeBox.x);
  await expect(page.getByRole("button", { name: "Add transaction" }).first()).toBeVisible();

  // Profile image fallback + keyboard open + Escape + outside click.
  await trigger.press("ArrowDown");
  const menu = page.getByRole("menu", { name: "Profile" });
  await expect(menu).toBeVisible();
  await expect(menu.locator("img")).toHaveCount(0);
  await expect(menu.locator('[data-slot="profile-avatar"]').first().locator("svg")).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "My profile" })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "Connections" })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "Backup & data" })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "Settings" })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "Sign out" })).toBeVisible();
  await expect(menu.getByText(/Guest|Local-only profile/).first()).toBeVisible();
  // No invented sync / published workspace claims.
  await expect(menu.getByText(/^Synced$/)).toHaveCount(0);
  await expect(
    page.locator('[data-slot="profile-menu"]').getByText(/Synced|Sync conflict/),
  ).toHaveCount(0);
  await page.screenshot({
    path: `${screenshotDir}/03-profile-avatar-dropdown.png`,
    fullPage: true,
  });

  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(trigger).toBeFocused();
  await trigger.click();
  await expect(menu).toBeVisible();
  await page.mouse.click(20, 200);
  await expect(menu).toBeHidden();

  // Required navigation destinations (check hrefs; don't mutate app state).
  await trigger.click();
  await expect(menu.getByRole("menuitem", { name: "My profile" })).toHaveAttribute(
    "href",
    /\/profile\/?$/,
  );
  await expect(menu.getByRole("menuitem", { name: "Connections" })).toHaveAttribute(
    "href",
    /\/settings\/?#connections$/,
  );
  await expect(menu.getByRole("menuitem", { name: "Backup & data" })).toHaveAttribute(
    "href",
    /\/backup\/?$/,
  );
  await expect(menu.getByRole("menuitem", { name: "Settings" })).toHaveAttribute(
    "href",
    /\/settings\/?$/,
  );

  // Existing guest connection + recovery access (local rendering check).
  await expect(menu.getByRole("menuitem", { name: "Connect Google" })).toBeVisible();
});

test("04 + 05 Profile page calendar/financial year; stats reconcile; connections/data; empty safe", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await completeOnboarding(page);
  await seedProfileSynthetic(page);
  await page.goto("/profile/");
  await expect(page.getByRole("heading", { name: "Profile", exact: true, level: 1 })).toBeVisible();

  // Identity
  await expect(page.getByRole("heading", { name: "Profile identity", exact: true })).toBeVisible();
  await expect(page.locator('[data-slot="profile-avatar"]').first()).toBeVisible();
  await expect(page.getByText(/Local-only profile|Guest account/).first()).toBeVisible();

  // A + B + C hierarchy
  await expect(page.getByRole("heading", { name: "Annual spending" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Personal financial statistics" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Connections and integrations" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Data and preferences" })).toBeVisible();

  const periodGroup = page.getByRole("group", { name: "Reporting period" });
  await expect(periodGroup.getByRole("button", { name: "Calendar year" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(periodGroup.getByRole("button", { name: "Financial year" })).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  await expect(page.getByRole("heading", { name: /Calendar year \d{4}/ })).toBeVisible();
  // Seeded: expenses 10_000 + 4_000 - 1_000 + 2_000 = 15_000 paise; transfer/card/income excluded.
  await expect(page.locator(".money.text-3xl").first()).toHaveText("₹150.00");
  await expect(
    page.getByText("Transactions recorded").locator("..").getByText(/\d+/),
  ).toBeVisible();
  const transactionsRecorded = page
    .getByText("Transactions recorded", { exact: true })
    .locator("..")
    .locator(".money");
  const spendingTransactions = page
    .getByText("Spending transactions", { exact: true })
    .locator("..")
    .locator(".money");
  // Transaction count is not spending-transaction count.
  expect(await transactionsRecorded.textContent()).not.toBeNull();
  expect(Number(await transactionsRecorded.textContent())).toBeGreaterThan(
    Number(await spendingTransactions.textContent()),
  );
  await expect(
    page
      .getByText("Days with recorded transactions", { exact: true })
      .locator("..")
      .locator(".money"),
  ).toHaveText("1");
  // Top spending category selection: Synthetic Category Two has 4_000 + 2_000 = 6_000 paise;
  // Synthetic Category One has 10_000 - 1_000 = 9_000 paise; so Category One wins.
  await expect(
    page
      .getByText("Top spending category", { exact: true })
      .locator("..")
      .getByText(/Synthetic/),
  ).toContainText("Synthetic Category One");
  await expect(
    page.getByText("Average daily spending").locator("..").locator(".money"),
  ).toBeVisible();
  await expect(page.getByRole("heading", { name: "Monthly spending" })).toBeVisible();
  await expect(page.locator(".recharts-responsive-container").first()).toBeVisible();

  // D connections + E data/preferences links (existing destinations; no live calls).
  await expect(page.getByRole("link", { name: /Gmail \/ Financial Imports/ })).toHaveAttribute(
    "href",
    /\/email\/?$/,
  );
  await expect(
    page
      .locator("#connections")
      .getByRole("link", { name: /Connections/ })
      .first(),
  ).toBeVisible();
  await expect(
    page
      .locator("#account-connection")
      .getByRole("button", { name: /Google/i })
      .first(),
  ).toBeVisible();
  await expect(
    page.locator("#data-preferences").getByRole("link", { name: /Backup & restore/ }),
  ).toHaveAttribute("href", /\/backup\/?$/);
  await expect(
    page.locator("#data-preferences").getByRole("link", { name: /Privacy & security/ }),
  ).toHaveAttribute("href", /\/settings\/?#security$/);
  await expect(
    page.locator("#data-preferences").getByRole("link", { name: /App preferences/ }),
  ).toBeVisible();
  await expect(
    page.locator("#data-preferences").getByRole("link", { name: /Cloud sync & workspace/ }),
  ).toBeVisible();
  // No dead/fabricated Year in Review.
  await expect(page.getByText(/Year in Review|Past year reviews/i)).toHaveCount(0);

  await page.screenshot({ path: `${screenshotDir}/04-profile-calendar-year.png`, fullPage: true });

  // Financial year switching + period-dependent stats.
  await periodGroup.getByRole("button", { name: "Financial year" }).click();
  await expect(periodGroup.getByRole("button", { name: "Financial year" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.getByRole("heading", { name: /FY \d{4}–\d{2}/ })).toBeVisible();
  await expect(page.getByText(/FY \d{4}–\d{2}/)).toBeVisible();
  await page.screenshot({ path: `${screenshotDir}/05-profile-financial-year.png`, fullPage: true });

  // Back + forward period; empty periods not invented; no NaN.
  await periodGroup.getByRole("button", { name: "Calendar year" }).click();
  await expect(page.locator("body")).not.toContainText("NaN");
  await expect(page.locator("body")).not.toContainText("Infinity");
});

test("04b hidden-amount privacy; dark theme; mobile; guest/local-only empty workspace", async ({
  page,
}) => {
  // Hidden amounts — synthetic data only.
  await page.setViewportSize({ width: 1440, height: 1000 });
  await completeOnboarding(page);
  await seedProfileSynthetic(page);
  await page.goto("/settings/");
  const hideAmounts = page.getByRole("checkbox", { name: "Hide amounts on Overview" });
  await hideAmounts.click();
  await expect(hideAmounts).toBeChecked();
  await page.goto("/profile/");
  await expect(page.locator(".money.text-3xl").first()).toHaveText("••••");
  await expect(page.locator("body")).not.toContainText("₹150.00");

  // Dark theme + screenshot.
  await page.evaluate(() => document.documentElement.classList.add("dark"));
  await page.screenshot({ path: `${screenshotDir}/08-dark-mode-profile.png`, fullPage: true });

  // Mobile layout.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("heading", { name: "Annual spending" })).toBeVisible();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
  ).toBe(true);
  await page.screenshot({ path: `${screenshotDir}/07-mobile-profile.png`, fullPage: true });
});

test("06 guest / local-only Profile; empty workspace; no fabricated info; no dead CTAs", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await completeOnboarding(page); // no synthetic records
  await page.goto("/profile/");
  await expect(page.getByRole("heading", { name: "Guest account", exact: true })).toBeVisible();
  await expect(page.getByText(/Local-only profile|Guest account/).first()).toBeVisible();
  await expect(page.locator(".money.text-3xl").first()).toHaveText("₹0.00");
  await expect(page.getByText("No recorded transactions in this period.").first()).toBeVisible();
  await expect(page.getByText("No spending", { exact: true })).toBeVisible();
  await expect(page.getByText("No recorded spending in this period.")).toHaveCount(0); // chart block replaced
  await expect(page.locator("body")).not.toContainText("NaN");
  // Backup, connections, preferences, recovery affordances remain reachable.
  await expect(
    page.locator("#connections").getByRole("link", { name: /Google account/ }),
  ).toBeVisible();
  await expect(
    page.locator("#data-preferences").getByRole("link", { name: /Backup & restore/ }),
  ).toBeVisible();
  await expect(
    page.locator("#data-preferences").getByRole("link", { name: /Guest recovery/ }),
  ).toHaveCount(0); // cloud-only recovery; don't invent local recovery
  await page.screenshot({
    path: `${screenshotDir}/06-guest-local-only-profile.png`,
    fullPage: true,
  });
});
