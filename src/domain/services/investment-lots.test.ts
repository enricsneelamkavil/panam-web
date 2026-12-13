import { describe, expect, it } from "vitest";

import {
  acquisitionGrossMinor,
  addInvestmentQuantities,
  normalizeInvestmentDecimal,
} from "../investment-decimal";
import type { InvestmentLot } from "../models/entities";
import {
  acquisitionCostMinor,
  acquisitionLotsInOrder,
  directAcquisitionChargesMinor,
  summarizeInvestmentAcquisition,
} from "./investment-lots";

const lot: InvestmentLot = {
  id: "lot-b",
  acquiredOn: "2026-01-15",
  quantity: "100",
  unitPriceDecimal: "50.125",
  directCharges: {
    complete: true,
    items: [
      { description: "Brokerage", amountMinor: 200 },
      { description: "Exchange charge", amountMinor: 50 },
    ],
  },
};

describe("exact investment decimals", () => {
  it("normalizes insignificant padding without losing precision", () => {
    expect(normalizeInvestmentDecimal("  00012.00000000000100 ")).toEqual({
      ok: true,
      value: "12.000000000001",
    });
    expect(normalizeInvestmentDecimal("000.000")).toEqual({ ok: true, value: "0" });
    expect(normalizeInvestmentDecimal("999999999999999.999999999999").ok).toBe(true);
    expect(addInvestmentQuantities("0.100000000001", "0.200000000002")).toEqual({
      ok: true,
      value: "0.300000000003",
    });
  });

  it.each(["", "-1", "+1", "1,000", ".5", "1.", "1e3", "NaN", "Infinity", "١"])(
    "rejects %j",
    (input) => {
      expect(normalizeInvestmentDecimal(input).ok).toBe(false);
    },
  );

  it("rejects unsupported precision, magnitude and quantity addition overflow", () => {
    for (const input of ["0.0000000000001", "1000000000000000"]) {
      expect(normalizeInvestmentDecimal(input)).toMatchObject({
        ok: false,
        error: { code: "investment.decimal-limit" },
      });
    }
    expect(addInvestmentQuantities("999999999999999.999999999999", "0.000000000001").ok).toBe(
      false,
    );
    expect(addInvestmentQuantities("0.1", "-1").ok).toBe(false);
  });

  it("multiplies fractional mutual fund units by exact NAV and rounds gross once", () => {
    expect(acquisitionGrossMinor("1.234567", "25.6789")).toEqual({ ok: true, value: 3170 });
    expect(acquisitionGrossMinor("2", "0.0025")).toEqual({ ok: true, value: 1 });
    expect(acquisitionGrossMinor("1", "0.004999999999")).toEqual({ ok: true, value: 0 });
    expect(acquisitionGrossMinor("1", "0.005000000001")).toEqual({ ok: true, value: 1 });
    expect(acquisitionGrossMinor("1", "0.0000000000001").ok).toBe(false);
  });

  it("checks the safe integer-paise boundary after rounding", () => {
    expect(acquisitionGrossMinor("1", "90071992547409.914")).toEqual({
      ok: true,
      value: Number.MAX_SAFE_INTEGER,
    });
    expect(acquisitionGrossMinor("1", "90071992547409.915")).toMatchObject({
      ok: false,
      error: { code: "investment.gross-overflow" },
    });
  });
});

describe("investment acquisition lots", () => {
  it("adds separate direct charges to gross without rounding again", () => {
    expect(acquisitionGrossMinor("100", "50.125")).toEqual({ ok: true, value: 501250 });
    expect(directAcquisitionChargesMinor(lot.directCharges!.items)).toEqual({
      ok: true,
      value: 250,
    });
    expect(acquisitionCostMinor(lot)).toEqual({ ok: true, value: 501500 });
    expect(acquisitionCostMinor({ ...lot, grossAmountMinor: 501250 })).toEqual({
      ok: true,
      value: 501500,
    });
    expect(acquisitionCostMinor({ ...lot, grossAmountMinor: 501249 })).toMatchObject({
      ok: false,
      error: { code: "investment.gross-mismatch" },
    });
  });

  it("distinguishes unknown charges, partial charges, and confirmed zero charges", () => {
    const sourceGross = { id: "historical", acquiredOn: "2025-04-04", grossAmountMinor: 55 };
    expect(acquisitionCostMinor(sourceGross)).toEqual({ ok: true, value: undefined });
    expect(
      acquisitionCostMinor({
        ...sourceGross,
        directCharges: { complete: false, items: lot.directCharges!.items },
      }),
    ).toEqual({ ok: true, value: undefined });
    expect(
      acquisitionCostMinor({ ...sourceGross, directCharges: { complete: true, items: [] } }),
    ).toEqual({ ok: true, value: 55 });
    expect(
      acquisitionCostMinor({
        ...lot,
        quantity: "1",
        unitPriceDecimal: "0",
        directCharges: { complete: true, items: [] },
      }),
    ).toEqual({
      ok: true,
      value: 0,
    });
  });

  it("rejects invalid paise and overflow for gross, charges, lot cost and holding cost", () => {
    const charge = (amountMinor: number) => ({ description: "Exchange charge", amountMinor });
    for (const amount of [-1, 0.1, Number.MAX_SAFE_INTEGER + 1]) {
      expect(directAcquisitionChargesMinor([charge(amount)]).ok).toBe(false);
      expect(acquisitionCostMinor({ ...lot, grossAmountMinor: amount }).ok).toBe(false);
    }
    expect(directAcquisitionChargesMinor([charge(Number.MAX_SAFE_INTEGER), charge(1)]).ok).toBe(
      false,
    );
    const large = {
      id: "large",
      acquiredOn: "2025-01-01",
      grossAmountMinor: Number.MAX_SAFE_INTEGER,
      directCharges: { complete: true, items: [] },
    };
    expect(
      acquisitionCostMinor({ ...large, directCharges: { complete: true, items: [charge(1)] } }).ok,
    ).toBe(false);
    expect(
      summarizeInvestmentAcquisition({
        lots: [lot, large],
        quantityComplete: false,
        costComplete: true,
      }).ok,
    ).toBe(false);
  });

  it("derives quantities and costs from multiple lots in stable acquisition order", () => {
    const earlier = {
      id: "lot-z",
      acquiredOn: "2025-01-01",
      quantity: "0.234",
      grossAmountMinor: 30,
      directCharges: { complete: true, items: [] },
    };
    const sameDay = {
      ...earlier,
      id: "lot-a",
      acquiredOn: lot.acquiredOn,
      quantity: "10.000000000001",
    };
    const lots = [lot, earlier, sameDay];
    expect(acquisitionLotsInOrder(lots).map((entry) => entry.id)).toEqual([
      "lot-z",
      "lot-a",
      "lot-b",
    ]);
    expect(lots[0]).toBe(lot);
    const expected = {
      ok: true,
      value: {
        quantity: { status: "complete", known: "110.234000000001" },
        costBasisMinor: { status: "complete", known: 501560 },
      },
    };
    expect(
      summarizeInvestmentAcquisition({ lots, quantityComplete: true, costComplete: true }),
    ).toEqual(expected);
    expect(
      summarizeInvestmentAcquisition({
        lots: [...lots].reverse(),
        quantityComplete: true,
        costComplete: true,
      }),
    ).toEqual(expected);
  });

  it("distinguishes absent history, partial history and independently complete totals", () => {
    expect(summarizeInvestmentAcquisition()).toEqual({
      ok: true,
      value: { quantity: { status: "unknown" }, costBasisMinor: { status: "unknown" } },
    });
    const datedOnly = { id: "old-lot", acquiredOn: "2024-03-15" };
    expect(
      summarizeInvestmentAcquisition({
        lots: [lot, datedOnly],
        quantityComplete: false,
        costComplete: false,
      }),
    ).toEqual({
      ok: true,
      value: {
        quantity: { status: "partial", known: "100" },
        costBasisMinor: { status: "partial", known: 501500 },
      },
    });
    expect(
      summarizeInvestmentAcquisition({
        lots: [{ ...datedOnly, quantity: "0.125" }],
        quantityComplete: true,
        costComplete: false,
      }),
    ).toEqual({
      ok: true,
      value: {
        quantity: { status: "complete", known: "0.125" },
        costBasisMinor: { status: "unknown" },
      },
    });
  });

  it("rejects duplicate IDs, zero-quantity lots, and completeness unsupported by lots", () => {
    const datedOnly = { id: "old-lot", acquiredOn: "2024-03-15" };
    for (const invalid of [
      { lots: [lot, { ...lot }], quantityComplete: false, costComplete: false },
      { lots: [{ ...lot, quantity: "0" }], quantityComplete: false, costComplete: false },
      { lots: [datedOnly], quantityComplete: true, costComplete: false },
      { lots: [datedOnly], quantityComplete: false, costComplete: true },
    ]) {
      expect(summarizeInvestmentAcquisition(invalid).ok).toBe(false);
    }
  });
});

describe("purchase gross reconciliation", () => {
  const fractional = {
    ...lot,
    quantity: "10.123",
    unitPriceDecimal: "98.76",
    directCharges: {
      complete: true,
      items: [
        { description: "Brokerage", amountMinor: 200 },
        { description: "Exchange charge", amountMinor: 50 },
      ],
    },
  };
  it("rounds 10.123 times 98.76 once, agrees with matching gross and adds itemized charges", () => {
    expect(acquisitionGrossMinor(fractional.quantity, fractional.unitPriceDecimal)).toEqual({
      ok: true,
      value: 99_975,
    });
    expect(acquisitionCostMinor(fractional)).toEqual({ ok: true, value: 100_225 });
    expect(acquisitionCostMinor({ ...fractional, grossAmountMinor: 99_975 })).toEqual({
      ok: true,
      value: 100_225,
    });
  });

  it("requires a choice between differing gross values and charges the chosen gross", () => {
    const reported = { ...fractional, grossAmountMinor: 100_000 };
    expect(acquisitionCostMinor(reported)).toMatchObject({
      ok: false,
      error: { code: "investment.gross-mismatch" },
    });
    expect(acquisitionCostMinor({ ...reported, confirmedGrossAmountMinor: 100_000 })).toEqual({
      ok: true,
      value: 100_250,
    });
    expect(acquisitionCostMinor({ ...reported, confirmedGrossAmountMinor: 99_975 })).toEqual({
      ok: true,
      value: 100_225,
    });
    for (const amount of [-1, 99_990, 99_975.5, Number.MAX_SAFE_INTEGER + 1]) {
      expect(acquisitionCostMinor({ ...reported, confirmedGrossAmountMinor: amount }).ok).toBe(
        false,
      );
    }
    expect(acquisitionCostMinor({ ...fractional, confirmedGrossAmountMinor: 99_975 }).ok).toBe(
      false,
    );
  });

  it("rejects overflow after adding charges to a confirmed source gross", () => {
    expect(
      acquisitionCostMinor({
        ...fractional,
        grossAmountMinor: Number.MAX_SAFE_INTEGER,
        confirmedGrossAmountMinor: Number.MAX_SAFE_INTEGER,
      }),
    ).toMatchObject({ ok: false, error: { code: "investment.cost-overflow" } });
  });
});
