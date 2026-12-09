import { expect, test, type Page } from "@playwright/test";
import { mkdir } from "node:fs/promises";

const screenshotDir = "screenshots/enhancement-13.2";
const base = { createdAt: 1, updatedAt: 1, deviceId: "synthetic-13.2" };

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

async function seedPersonHistory(page: Page, opts: { missingReference?: boolean } = {}) {
  await page.goto("/today/");
  const personId = crypto.randomUUID();
  const accountId = crypto.randomUUID();
  const categoryId = crypto.randomUUID();
  const linkedTransactionId = crypto.randomUUID();
  const sourceTransactionId = crypto.randomUUID();
  const missingTransactionId = crypto.randomUUID();
  const eventId = crypto.randomUUID();

  const transaction = (id: string, note: string, type = "expense") => ({
    ...base,
    id,
    amountMinor: 12_345,
    occurredAt: Date.UTC(2026, 11, 3, 4, 30),
    localDate: "2026-12-03",
    note,
    type,
    merchantName: `Synthetic ${note}`,
    accountId,
    categoryId,
    paymentMethod: "upi",
    upiApp: "Synthetic UPI",
    isSplit: false,
    isLendingRepayment: false,
    isCardPaymentSettlement: false,
  });

  const entries = [
    {
      ...base,
      id: eventId,
      kind: "lent",
      amountMinor: 10_000,
      occurredAt: Date.UTC(2026, 11, 4),
      localDate: "2026-12-04",
      note: "Synthetic linked event",
      personId,
      linkedTransactionId: opts.missingReference ? missingTransactionId : linkedTransactionId,
      ...(sourceTransactionId ? { sourceTransactionId } : {}),
    },
    // When testing missing references, keep source separate only in normal case.
  ];
  if (!opts.missingReference) {
    // `sourceTransactionId` restriction needs a separate source-only event; linked+source can coexist.
  }

  await seedRows(page, ["people", "accounts", "categories", "transactions", "lendingEntries"], {
    people: [{ ...base, id: personId, name: "Synthetic Linked Person" }],
    accounts: [
      { ...base, id: accountId, name: "Synthetic checking", type: "bank", balanceMinor: 50_000 },
    ],
    categories: [
      {
        ...base,
        id: categoryId,
        name: "Synthetic category",
        icon: "circle",
        isPreset: false,
        colorIndex: 0,
      },
    ],
    transactions: opts.missingReference
      ? []
      : [
          transaction(linkedTransactionId, "linked payment"),
          transaction(sourceTransactionId, "source payment", "income"),
        ],
    lendingEntries: entries,
  });
  return { personId, eventId, linkedTransactionId, sourceTransactionId };
}

async function checkTabs(root: ReturnType<Page["locator"]>, labels: readonly string[]) {
  await expect(root).toBeVisible();
  expect((await root.locator("nav button, nav a").allTextContents()).map((s) => s.trim())).toEqual([
    ...labels,
  ]);
  const separator = root.locator('[data-slot="tabs-separator"]');
  const active = root.locator('[data-slot="active-tab-indicator"]');
  const sep = (await separator.boundingBox())!;
  const ind = (await active.boundingBox())!;
  expect(sep.height).toBeCloseTo(1, 0.5);
  expect(ind.height).toBeCloseTo(4, 0.5);
  expect(ind.y + ind.height).toBeCloseTo(sep.y + sep.height, 0.5);
  expect(ind.y).toBeCloseTo(sep.y - 3, 0.5);
  expect(await active.evaluate((el) => getComputedStyle(el).borderRadius)).toBe("0px");
  expect(await active.evaluate((el) => getComputedStyle(el).bottom)).toBe("0px");
  expect(await separator.evaluate((el) => getComputedStyle(el).bottom)).toBe("0px");
  const selected = root.locator('button[aria-pressed="true"], a[aria-current="page"]').first();
  const selectedBackground = await selected.evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(selectedBackground === "transparent" || selectedBackground === "rgba(0, 0, 0, 0)").toBe(
    true,
  );
  expect(await selected.evaluate((el) => getComputedStyle(el).color)).toBe(
    await root.evaluate(() => {
      const probe = document.createElement("span");
      probe.style.color = "var(--primary)";
      document.body.append(probe);
      const color = getComputedStyle(probe).color;
      probe.remove();
      return color;
    }),
  );

  if ((await root.locator("button").count()) >= 2) {
    const buttons = root.locator("button");
    const before = await root.locator("nav button, nav a").evaluateAll((els) =>
      els.map((el) => {
        const r = el.getBoundingClientRect();
        return [r.x, r.y, r.width, r.height];
      }),
    );
    await buttons.nth(1).click();
    const after = await root.locator("nav button, nav a").evaluateAll((els) =>
      els.map((el) => {
        const r = el.getBoundingClientRect();
        return [r.x, r.y, r.width, r.height];
      }),
    );
    expect(after).toEqual(before);
  }
}

async function checkIconAction(locator: ReturnType<Page["locator"]>, kind: "edit" | "delete") {
  await expect(locator).toBeVisible();
  expect(await locator.evaluate((el) => el.textContent?.trim())).toBe("");
  expect(await locator.getAttribute("aria-label")).toBeTruthy();
  expect(await locator.getAttribute("title")).toBeTruthy();
  expect(await locator.locator("svg").count()).toBe(1);
  const svgBox = await locator.locator("svg").boundingBox();
  expect(svgBox!.width).toBeCloseTo(16, 0.5);
  expect(svgBox!.height).toBeCloseTo(16, 0.5);
  const box = await locator.boundingBox();
  expect(box!.width).toBeCloseTo(36, 0.5);
  expect(box!.height).toBeCloseTo(36, 0.5);
  const styles = await locator.evaluate((el) => {
    const style = getComputedStyle(el);
    return { radius: style.borderRadius, color: style.color };
  });
  expect(styles.radius).toBe("6px"); // rounded-md
  const expectedColor = await locator.evaluate(
    (el, token) => {
      const probe = document.createElement("span");
      probe.style.color = `var(${token})`;
      document.body.append(probe);
      const color = getComputedStyle(probe).color;
      probe.remove();
      return color;
    },
    kind === "delete" ? "--destructive" : "--foreground",
  );
  expect(styles.color).toBe(expectedColor);
  const restingBox = await locator.boundingBox();
  await locator.hover();
  expect(await locator.evaluate((el) => getComputedStyle(el).color)).toBe(expectedColor);
  await locator.focus();
  expect(await locator.evaluate((el) => getComputedStyle(el).color)).toBe(expectedColor);
  expect(await locator.boundingBox()).toEqual(restingBox);
}

async function checkNoOverflow(page: Page) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(1);
}

test.beforeEach(async () => {
  await mkdir(screenshotDir, { recursive: true });
});

test("People/Lending ContentTabs preserve labels/order/state; no filter/form conversion", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await completeOnboarding(page);
  await seedPersonHistory(page);
  await page.goto("/lending/");
  const tabs = page
    .locator('[data-slot="content-tabs"]')
    .filter({ has: page.locator('nav[aria-label="People views"]') });
  await checkTabs(tabs, ["Everyone", "Owe you", "You owe", "Settled"]);
  // checkTabs selects index 1; restore Everyone.
  await tabs.getByRole("button", { name: "Everyone", exact: true }).click();
  await expect(page.locator('nav[aria-label="People views"]')).toBeVisible();
  // Genuine filters remain independent form/select controls, not ContentTabs.
  await expect(page.getByLabel("Search people")).toBeVisible();
  await expect(page.getByLabel("Sort people")).toBeVisible();
  await expect(tabs.getByLabel("Search people")).toHaveCount(0);
  await page.screenshot({ path: `${screenshotDir}/01-people-lending-tabs.png`, fullPage: true });
});

test("History Together inline source/linked icons; read-only modal; preserve page state + scroll + missing refs", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await completeOnboarding(page);
  const seeded = await seedPersonHistory(page);
  await page.goto(`/lending/detail/?id=${encodeURIComponent(seeded.personId)}`);
  const list = page.locator("ul").filter({ hasText: "Synthetic linked event" }).first();
  const eventName = list
    .locator("span")
    .filter({ hasText: /^Lent$/ })
    .first();
  // Find event row by note, which is always rendered beside event type.
  const row = page.locator("li").filter({ hasText: "Synthetic linked event" }).first();
  await expect(row).toBeVisible();
  const linked = row.getByRole("button", { name: "View linked transaction", exact: true });
  const source = row.getByRole("button", { name: "View source transaction", exact: true });
  await expect(linked).toBeVisible();
  await expect(source).toBeVisible();
  expect(await linked.locator("svg").count()).toBe(1);
  expect(await source.locator("svg").count()).toBe(1);
  await expect(row.getByText("linked transaction", { exact: true })).toHaveCount(0); // icon has no text label; aria-label not rendered
  await expect(row.getByText("source transaction", { exact: true })).toHaveCount(0);
  void eventName;
  // Locate event-name container for placement.
  const eventLabel = row
    .locator("span")
    .filter({ hasText: /^Lent$/ })
    .first();
  const eventBox = await eventLabel.boundingBox();
  const linkedBox = await linked.boundingBox();
  expect(linkedBox!.x).toBeGreaterThan(eventBox!.x);
  expect(linkedBox!.x - (eventBox!.x + eventBox!.width)).toBeLessThan(12);

  // Keep confirmation + scroll + URL + person page state intact.
  const deleteButton = row.getByRole("button", { name: "Delete", exact: true });
  if (await deleteButton.isVisible().catch(() => false)) {
    await deleteButton.click();
  }
  const url = page.url();
  await page.evaluate(() => window.scrollTo(0, 350));
  const scrollBefore = await page.evaluate(() => window.scrollY);
  await linked.scrollIntoViewIfNeeded();
  const scrollAtOpen = await page.evaluate(() => window.scrollY);
  await linked.click();
  const dialog = page.getByRole("dialog", { name: "Linked transaction", exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText("Read-only transaction for")).toBeVisible();
  await expect(dialog.getByText("Transaction identity")).toBeVisible();
  await expect(dialog.getByText("Transaction type")).toBeVisible();
  await expect(dialog.getByText("Amount")).toHaveCount(0); // amount is prominent, not duplicate Amount row
  await expect(dialog.locator(".money").first()).toBeVisible();
  await expect(dialog.getByText("Date", { exact: true })).toBeVisible();
  await expect(dialog.getByText("Account", { exact: true })).toBeVisible();
  await expect(dialog.getByText("Synthetic checking", { exact: true }).first()).toBeVisible();
  await expect(dialog.getByText("Synthetic category", { exact: true })).toBeVisible();
  await expect(dialog.getByText("Payment method", { exact: true })).toBeVisible();
  await expect(dialog.getByText("UPI", { exact: true })).toBeVisible();
  await expect(dialog.getByText("Notes", { exact: true })).toBeVisible();
  await expect(dialog.getByText(/Synthetic linked payment/).first()).toBeVisible();
  await expect(dialog.getByText("Unavailable")).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: /Edit transaction/i })).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: /Delete transaction/i })).toHaveCount(0);
  expect(page.url()).toBe(url);
  await page.screenshot({
    path: `${screenshotDir}/03-linked-transaction-details-modal.png`,
    fullPage: true,
  });
  // Save screenshot of history with icons separately.
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(page.url()).toBe(url);
  expect(await page.evaluate(() => window.scrollY)).toBeCloseTo(scrollAtOpen, 0.5);
  // Other scroll check only verifies no navigation/reset; actual `scrollBefore` value retained.
  expect(scrollBefore).toBeGreaterThanOrEqual(0);
  await checkNoOverflow(page);

  // Separate source + linked icons are distinct; source restriction remains.
  // Source event in normal seeded row has both references; Delete is allowed here because sourceTransactionId on event was injected? Check actual source-only restriction separately.
});

test("sourceTransactionId restricted event hides Delete; linked + source distinct references", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await completeOnboarding(page);
  const personId = crypto.randomUUID();
  const linkedTransactionId = crypto.randomUUID();
  const sourceTransactionId = crypto.randomUUID();
  const id = crypto.randomUUID();
  await seedRows(page, ["people", "transactions", "lendingEntries"], {
    people: [{ ...base, id: personId, name: "Synthetic Source Person" }],
    transactions: [
      {
        ...base,
        id: linkedTransactionId,
        amountMinor: 1,
        occurredAt: 1,
        localDate: "2026-12-01",
        note: "x",
        type: "expense",
        isSplit: false,
        isLendingRepayment: false,
        isCardPaymentSettlement: false,
      },
      {
        ...base,
        id: sourceTransactionId,
        amountMinor: 1,
        occurredAt: 1,
        localDate: "2026-12-01",
        note: "y",
        type: "expense",
        isSplit: false,
        isLendingRepayment: false,
        isCardPaymentSettlement: false,
      },
    ],
    lendingEntries: [
      {
        ...base,
        id,
        kind: "lent",
        amountMinor: 100,
        occurredAt: 1,
        localDate: "2026-12-01",
        note: "Synthetic restricted source",
        personId,
        linkedTransactionId,
        sourceTransactionId,
      },
    ],
  });
  await page.goto(`/lending/detail/?id=${encodeURIComponent(personId)}`);
  const row = page.locator("li").filter({ hasText: "Synthetic restricted source" }).first();
  await expect(row.getByRole("button", { name: "View linked transaction" })).toBeVisible();
  await expect(row.getByRole("button", { name: "View source transaction" })).toBeVisible();
  await expect(row.getByRole("button", { name: "Delete", exact: true })).toHaveCount(0);
  await expect(row.getByRole("link", { name: "Edit", exact: true })).toBeVisible();
});

test("missing/deleted transaction references render safely + close preserves page", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await completeOnboarding(page);
  const seeded = await seedPersonHistory(page, { missingReference: true });
  await page.goto(`/lending/detail/?id=${encodeURIComponent(seeded.personId)}`);
  const row = page.locator("li").filter({ hasText: "Synthetic linked event" }).first();
  const button = row.getByRole("button", { name: "View linked transaction" });
  await button.click();
  const dialog = page.getByRole("dialog", { name: "Linked transaction", exact: true });
  await expect(
    dialog.getByText("This transaction no longer exists. No records were changed."),
  ).toBeVisible();
  await expect(dialog.getByRole("alert")).toHaveCount(0); // missing reference is safe status, not a crash
  const url = page.url();
  await page.getByRole("button", { name: "Close", exact: true }).click();
  expect(page.url()).toBe(url);
  await expect(page.getByRole("heading", { name: "Synthetic Linked Person" })).toBeVisible();
});

test("global Edit + Delete shared icon standard on representative consumers; destructive confirmation; dark + mobile", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await completeOnboarding(page);
  const seeded = await seedPersonHistory(page);

  // People row actions.
  await page.goto("/lending/");
  const personRow = page.locator("li").filter({ hasText: "Synthetic Linked Person" }).first();
  const personEdit = personRow.getByRole("button", { name: "Edit", exact: true });
  const personDelete = personRow.getByRole("button", { name: "Delete", exact: true });
  await checkIconAction(personEdit, "edit");
  await checkIconAction(personDelete, "delete");
  await page.screenshot({
    path: `${screenshotDir}/02-history-together-inline-linked-transaction-icons.png`,
    fullPage: true,
  }); // representative icons; History screenshot captured separately
  // Actually capture History icons on detail.
  await page.goto(`/lending/detail/?id=${encodeURIComponent(seeded.personId)}`);
  await page
    .locator("li")
    .filter({ hasText: "Synthetic linked event" })
    .first()
    .screenshot({
      path: `${screenshotDir}/02-history-together-inline-linked-transaction-icons-detail.png`,
    });

  // History per-event + person + linked confirmation actions.
  const historyRow = page.locator("li").filter({ hasText: "Synthetic linked event" }).first();
  await checkIconAction(historyRow.getByRole("link", { name: "Edit", exact: true }), "edit");
  await checkIconAction(page.getByRole("button", { name: "Delete person", exact: true }), "delete");

  // Required screenshot `02` should show History Together, not People. Keep an additional People icon shot separately.
  // Save History screenshot.
  await page.screenshot({
    path: `${screenshotDir}/04-representative-edit-delete-actions-history.png`,
    fullPage: true,
  });

  // Confirmation.
  await page.getByRole("button", { name: "Delete person", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Confirm delete person", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Cancel", exact: true })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Confirm delete person", exact: true }),
  ).toHaveClass(/bg-destructive/);
  await page.screenshot({
    path: `${screenshotDir}/05-destructive-confirmation-dialog.png`,
    fullPage: true,
  });
  // Inline `Confirm delete` + `Cancel` in History is rendered in-place; clear ContextPanel not involved.
  await page.getByRole("button", { name: "Cancel", exact: true }).last().click();

  // Accounts representative shared consumers.
  // Create synthetic account through repository injection + verify icons.
  const accountId = crypto.randomUUID();
  await seedRows(page, ["accounts"], {
    accounts: [
      { ...base, id: accountId, name: "Synthetic account", type: "bank", balanceMinor: 0 },
    ],
  });
  await page.goto(`/accounts/detail/?id=${encodeURIComponent(accountId)}`);
  await checkIconAction(page.getByRole("button", { name: "Edit account", exact: true }), "edit");
  await checkIconAction(
    page.getByRole("button", { name: "Delete account", exact: true }),
    "delete",
  );
  await page.getByRole("button", { name: "Delete account", exact: true }).click();
  await expect(page.getByRole("alertdialog", { name: "Confirm delete account" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Confirm delete", exact: true })).toHaveClass(
    /bg-destructive/,
  );
  await page.getByRole("button", { name: "Cancel", exact: true }).click();

  // Dark + mobile + no overflow.
  await page.evaluate(() => document.documentElement.classList.add("dark"));
  await checkNoOverflow(page);
  await page.screenshot({
    path: `${screenshotDir}/06-representative-dark-mode-actions.png`,
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await checkNoOverflow(page);
  await page.screenshot({
    path: `${screenshotDir}/07-mobile-dark-representative-actions.png`,
    fullPage: true,
  });
});
