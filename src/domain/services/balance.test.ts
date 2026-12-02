import { describe, expect, it } from "vitest";

import {
  applyTransaction,
  applyTransfer,
  balanceDelta,
  cardPaymentCardDelta,
  reverseTransaction,
  reverseTransfer,
  transferDeltas,
} from "./balance";
import { account, transaction } from "../testing/factories";

describe("balanceDelta", () => {
  it("adds income-like money to bank/cash/wallet and reduces card debt", () => {
    for (const type of ["bank", "cash", "wallet"] as const) {
      expect(balanceDelta(type, 10_000, "income")).toBe(10_000);
      expect(balanceDelta(type, 10_000, "interest")).toBe(10_000);
      expect(balanceDelta(type, 10_000, "dividend")).toBe(10_000);
      expect(balanceDelta(type, 10_000, "refund")).toBe(10_000);
    }
    expect(balanceDelta("creditCard", 10_000, "income")).toBe(-10_000);
    expect(balanceDelta("creditCard", 10_000, "refund")).toBe(-10_000);
  });

  it("subtracts expense-like money from bank/cash/wallet and grows card debt", () => {
    for (const type of ["bank", "cash", "wallet"] as const) {
      expect(balanceDelta(type, 10_000, "expense")).toBe(-10_000);
      expect(balanceDelta(type, 10_000, "taxAndFee")).toBe(-10_000);
    }
    expect(balanceDelta("creditCard", 10_000, "expense")).toBe(10_000);
    expect(balanceDelta("creditCard", 10_000, "taxAndFee")).toBe(10_000);
  });

  it("applies an adjustment amount exactly as stored", () => {
    expect(balanceDelta("bank", -2_500, "adjustment")).toBe(-2_500);
    expect(balanceDelta("creditCard", 2_500, "adjustment")).toBe(2_500);
  });

  it("rejects negative non-adjustment amounts", () => {
    expect(() => balanceDelta("bank", -1, "expense")).toThrow();
  });
});

describe("apply and reverse", () => {
  it("is a no-op when any transaction is applied then reversed", () => {
    const types = ["income", "expense", "refund", "interest", "dividend", "taxAndFee"] as const;
    for (const accountType of ["bank", "cash", "wallet", "creditCard"] as const) {
      for (const type of types) {
        const original = account({ type: accountType, balanceMinor: 123_456 });
        const applied = applyTransaction(original, 7_777, type);
        const reversed = reverseTransaction(applied, 7_777, type);
        expect(reversed.balanceMinor).toBe(original.balanceMinor);
      }
    }
  });

  it("reverses a signed adjustment", () => {
    const original = account({ balanceMinor: 10_000 });
    const applied = applyTransaction(original, -3_000, "adjustment");
    expect(applied.balanceMinor).toBe(7_000);
    expect(reverseTransaction(applied, -3_000, "adjustment").balanceMinor).toBe(10_000);
  });
});

describe("transfers", () => {
  it("moves money out of the source and into the destination", () => {
    const source = account({ type: "bank", balanceMinor: 100_000 });
    const destination = account({ type: "wallet", balanceMinor: 0 });
    const result = applyTransfer(source, destination, 25_000);
    expect(result.source.balanceMinor).toBe(75_000);
    expect(result.destination.balanceMinor).toBe(25_000);
  });

  it("uses the card sign for a transfer destination", () => {
    const deltas = transferDeltas("cash", "creditCard", 10_000);
    expect(deltas.sourceDeltaMinor).toBe(-10_000);
    expect(deltas.destinationDeltaMinor).toBe(-10_000);
  });

  it("reverses the source leg when the destination was deleted", () => {
    const source = account({ type: "bank", balanceMinor: 75_000 });
    const result = reverseTransfer(source, null, 25_000);
    expect(result.source.balanceMinor).toBe(100_000);
    expect(result.destination).toBeNull();
  });
});

it("card payments reduce card debt by the full payment", () => {
  expect(cardPaymentCardDelta(50_000)).toBe(-50_000);
  expect(() => cardPaymentCardDelta(-1)).toThrow();
});

it("fixture transaction keeps integer paise", () => {
  expect(transaction({ amountMinor: 12_345 }).amountMinor).toBe(12_345);
});
