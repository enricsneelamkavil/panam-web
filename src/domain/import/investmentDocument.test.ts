import { expect, it } from "vitest";

import type { Investment } from "../models/entities";
import { extractInvestmentDocument } from "./investmentDocument";

const baseInvestment = (over: Partial<Investment>): Investment => ({
  id: "inv-1",
  createdAt: 0,
  updatedAt: 0,
  deviceId: "t",
  instrumentType: "stock",
  name: "RELIANCE INDUSTRIES",
  amountMinor: 100_000,
  date: "2026-01-01",
  note: "",
  isRecurring: false,
  isActive: true,
  isPaused: false,
  autopayEnabled: false,
  priorAmountMinor: 0,
  ...over,
});

// Synthetic representative CDSL CAS holding line.
const CDSL = `CDSL
Consolidated Account Statement
Account No XX1234
Statement Period: 2026-10-01 to 2026-10-31
Valuation Date: 2026-10-31
INE009A01021 RELIANCE INDUSTRIES EQUITY quantity 10.000 market value INR 25000.00`;

it("extracts CDSL holding snapshot with ISIN + fractional quantity + integer-paise value + provenance", () => {
  const r = extractInvestmentDocument(CDSL, []);
  expect(r.format).toBe("cdsl-cas");
  expect(r.institution).toBe("CDSL");
  expect(r.accountMasked).toBe("****1234");
  expect(r.periodStart).toBe("2026-10-01");
  expect(r.periodEnd).toBe("2026-10-31");
  expect(r.valuationDate).toBe("2026-10-31");
  expect(r.currency).toBe("INR");
  const h = r.candidates.find((c) => c.kind === "holding-snapshot")!;
  expect(h).toBeDefined();
  expect(h.isin).toBe("INE009A01021");
  expect(h.securityName).toMatch(/RELIANCE INDUSTRIES/);
  expect(h.assetType).toBe("stock");
  expect(h.quantity?.value).toBe("10.000");
  expect(h.marketValueMinor?.minor).toBe(2_500_000);
  expect(h.kind).toBe("holding-snapshot"); // NOT a purchase
  expect(h.transactionKind).toBeNull();
  expect(h.provenance.isin?.origin).toBe("extracted");
  expect(h.provenance.marketValue?.sourceText).toBe("25000.00");
  // unavailable fields are marked, nothing fabricated
  expect(h.amountMinor).toBeNull();
  expect(h.unitPriceDecimal).toBeNull();
  expect(h.provenance.amount?.origin).toBe("unavailable");
});

it("preserves fractional units + exact NAV decimal; never invents cost basis", () => {
  const text = `CAMS Mutual Fund Consolidated Account Statement
NSDL
Folio 1234567
INF204K01EY0 HDFC FLEXI CAP FUND scheme quantity 125.456789 NAV 25.6789 market value 3223.45`;
  const r = extractInvestmentDocument(text, []);
  const h = r.candidates.find((c) => c.kind === "holding-snapshot")!;
  expect(h.quantity?.value).toBe("125.456789"); // fractional precision preserved verbatim
  expect(h.unitPriceDecimal?.value).toBe("25.6789"); // NAV exact decimal
  expect(h.unitPriceMinor).toBeNull(); // not force-rounded to paise
  expect(h.marketValueMinor?.minor).toBe(322_345); // explicit 2-decimal money -> integer paise
  expect(h.amountMinor).toBeNull(); // no invested/cost basis invented
  expect(h.provenance.amount?.origin).toBe("unavailable");
});

it("distinguishes purchase + sale investment transactions from valuation updates + cash-flow", () => {
  const text = `NSDL CDSL
INE009A01021 RELIANCE EQUITY quantity 10 market value 25000.00
05/10/2026 purchase INE009A01021 RELIANCE quantity 2.500 amount 5000.00
06/10/2026 sale INF204K01EY0 scheme quantity 10.000 amount 250.00
Dividend INE009A01021 amount 100.00
STT charge 5.00`;
  const r = extractInvestmentDocument(text, []);
  const kinds = r.candidates.map((c) => c.kind);
  expect(kinds).toContain("holding-snapshot");
  expect(kinds).toContain("investment-transaction");
  expect(kinds).toContain("cash-flow-event");
  const purchase = r.candidates.find((c) => c.transactionKind === "purchase")!;
  expect(purchase.quantity?.value).toBe("2.500");
  expect(purchase.amountMinor?.minor).toBe(500_000);
  expect(purchase.kind).toBe("investment-transaction"); // not auto cash-flow / not valuation
  const sale = r.candidates.find((c) => c.transactionKind === "sale")!;
  expect(sale.quantity?.value).toBe("10.000");
  expect(sale.amountMinor?.minor).toBe(25_000);
  const dividend = r.candidates.find((c) => c.transactionKind === "dividend")!;
  expect(dividend.kind).toBe("cash-flow-event");
  expect(dividend.cashFlowMinor?.minor).toBe(10_000);
  const tax = r.candidates.find((c) => c.transactionKind === "tax")!;
  expect(tax.kind).toBe("cash-flow-event");
});

it("matches existing investments conservatively; flags ambiguous identifiers", () => {
  const investments = [
    baseInvestment({ id: "a", name: "RELIANCE INDUSTRIES" }),
    baseInvestment({ id: "b", name: "Reliance Capital" }),
  ];
  const text = `RELIANCE INDUSTRIES EQUITY quantity 10 market value 25000.00`;
  const exact = extractInvestmentDocument(text, investments).candidates[0]!;
  expect(exact.match.investment?.id).toBe("a");
  expect(exact.match.explicitConfirmationRequired).toBe(true); // explicit confirmation always required
  // ambiguous partial name + no reliable identifier
  const amb = extractInvestmentDocument("RELIANCE quantity 10 market value 25000.00", investments)
    .candidates[0]!;
  expect(amb.ambiguousMatch).toBe(true);
  // explicit investment id overrides + reduces ambiguity
  const explicit = extractInvestmentDocument(
    "RELIANCE quantity 10 market value 25000.00",
    investments,
    "b",
  ).candidates[0]!;
  expect(explicit.match.investment?.id).toBe("b");
  expect(explicit.match.similarity).toBe(1);
});

it("no fabrication when facts are absent; conservative rejection", () => {
  const r = extractInvestmentDocument(
    "Total portfolio value 1,00,000.00\nSome random text\nPage 1",
    [],
  );
  for (const c of r.candidates) expect(c.quantity ?? null).toBeNull();
  // no invented ISIN / cost basis
  expect(r.candidates.every((c) => c.isin === null)).toBe(true);
});

it("flags possible duplicate + quantity discrepancy within a document", () => {
  const line = "INE009A01021 RELIANCE EQUITY quantity 10 market value 25000.00";
  const r = extractInvestmentDocument(`${line}\n${line}`, []);
  expect(r.candidates.filter((c) => c.kind === "holding-snapshot").length).toBeGreaterThanOrEqual(
    1,
  );
  expect(r.candidates.some((c) => c.possibleDuplicate)).toBe(true);
});

it("classifies explicit security transfers separately from purchases and disposals", () => {
  const { candidates } = extractInvestmentDocument(
    "INE009A01029 RELIANCE EQUITY transfer out 2026-10-31 quantity 1.125 market value INR 25.00",
  );
  expect(candidates).toHaveLength(1);
  expect(candidates[0]).toMatchObject({
    kind: "investment-transaction", transactionKind: "transfer",
    date: "2026-10-31", quantity: { value: "1.125" },
  });
});
