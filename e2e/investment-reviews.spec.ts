import { expect, test } from "@playwright/test";

test.use({ serviceWorkers: "block" });
test.skip(process.env.NEXT_PUBLIC_PANAM_CLOUD_AUTH !== "true", "Uses the cloud static export.");

const ownerId = "18b1d201-8bbe-4b1a-ae6e-0e19164ad4ba";
const importId = "71b1d201-8bbe-4b1a-ae6e-0e19164ad4ba";
const lineId = "81b1d201-8bbe-4b1a-ae6e-0e19164ad4ba";
const timestamp = "2026-12-06T00:00:00.000Z";

const holdingCandidate = {
  kind: "holding-snapshot",
  transactionKind: null,
  securityName: "RELIANCE INDUSTRIES",
  isin: "INE009A01021",
  assetType: "stock",
  accountMasked: "****1234",
  quantity: { value: "10.000", source: "10.000" },
  unitPriceDecimal: { value: "2500.00", source: "2500.00" },
  unitPriceMinor: { minor: 250000, source: "2500.00" },
  marketValueMinor: { minor: 2500000, source: "25000.00" },
  amountMinor: null,
  cashFlowMinor: null,
  date: null,
  valuationDate: "2026-10-31",
  sourceText: "INE009A01021 RELIANCE INDUSTRIES EQUITY quantity 10.000 market value INR 25000.00",
  sourceLine: 6,
  provenance: { isin: { origin: "extracted", sourceText: "INE009A01021", sourceLine: 6 } },
  ambiguousMatch: false,
  quantityDiscrepancy: false,
  possibleDuplicate: false,
};

const syntheticImport = {
  id: importId,
  revision: importId,
  sourceName: "synthetic-cas.pdf",
  sha256: "a".repeat(64),
  metadata: {
    institution: "CDSL",
    accountMasked: "****1234",
    periodStart: "2026-10-01",
    periodEnd: "2026-10-31",
    valuationDate: "2026-10-31",
    currency: "INR",
    format: "cdsl-cas",
  },
  sourceDeletedAt: null,
  createdAt: timestamp,
  lines: [
    {
      id: lineId,
      importId,
      ordinal: 0,
      kind: "holding-snapshot",
      fingerprint: "fp",
      extracted: holdingCandidate,
      confirmed: null,
      investmentId: null,
      transactionId: null,
      decision: null,
    },
  ],
};

test("investment review renders on desktop and mobile with synthetic fixtures", async ({
  page,
}) => {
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
          targets: [],
          active: null,
          history: [],
          moreHistory: false,
        },
      });
    }
    if (path.endsWith("/reviews"))
      return route.fulfill({ json: { reviews: [], accounts: [], categories: [], more: false } });
    if (path === "/api/financial-imports/statements")
      return route.fulfill({ json: { statements: [] } });
    if (path === "/api/financial-imports/statements/passwords")
      return route.fulfill({ json: { credentials: [] } });
    if (path === "/api/financial-imports/investments")
      return route.fulfill({ json: { imports: [syntheticImport] } });
    return route.fulfill({ json: {} });
  });

  await page.goto("/email/");
  await page.getByRole("button", { name: "Use this device’s workspace" }).click();
  await expect(page.getByRole("heading", { name: "Investment review" })).toBeVisible();
  await expect(page.getByText("synthetic-cas.pdf")).toBeVisible();
  await expect(page.getByText(/CDSL/).first()).toBeVisible();
  await expect(page.getByText(/\*\*\*\*1234/).first()).toBeVisible();
  await expect(page.getByText(/2026-10-01/).first()).toBeVisible();
  // Holding review details
  await expect(page.getByText("RELIANCE INDUSTRIES").first()).toBeVisible();
  await expect(page.getByText(/ISIN INE009A01021/)).toBeVisible();
  await expect(page.getByText(/Stock \/ equity/)).toBeVisible();
  await expect(page.getByText("10.000").first()).toBeVisible(); // exact fractional source quantity
  await expect(page.getByText(/Holding snapshot/)).toBeVisible();
  await expect(page.getByRole("button", { name: /Approve valuation/ })).toBeVisible();
  await expect(page.getByText(/Valuation only/)).toBeVisible();
  await expect(page.getByText(/Saved passwords/).first()).toBeVisible();
  // Unknown / not fabricated
  await expect(page.getByText(/Unknown/).first()).toBeVisible();

  // Source deletion confirmation preserves approved records
  await page.getByRole("button", { name: /Remove source/i }).click();
  const dialog = page.getByRole("alertdialog", { name: /Confirm source removal/i });
  await expect(
    dialog.getByText(/Applied valuations, source fingerprints and review links remain/),
  ).toBeVisible();

  // No horizontal overflow on representative desktop + mobile.
  const width = page.viewportSize()!.width;
  const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(scrollWidth).toBeLessThanOrEqual(width + 1);
});
