import { describe, expect, it } from "vitest";

import { transaction } from "../testing/factories";
import {
  clearMerchant,
  derivedMerchants,
  derivedUpiApps,
  knownListFromNewlines,
  newlinesFromList,
  renameMerchant,
} from "./master-data";

describe("derived merchant totals", () => {
  it("aggregates trimmed duplicates using split shares and excludes non-flow records", () => {
    const result = derivedMerchants([
      transaction({
        merchantName: "Cafe",
        amountMinor: 1_001,
        isSplit: true,
        myPortionMinor: 501,
      }),
      transaction({ merchantName: " Cafe ", type: "taxAndFee", amountMinor: 99 }),
      transaction({ merchantName: "Cafe", type: "income", amountMinor: 200 }),
      transaction({ merchantName: "Other", amountMinor: 50 }),
      transaction({ merchantName: "   ", amountMinor: 9_999 }),
      transaction({ amountMinor: 9_999 }),
      transaction({ merchantName: "Cafe", type: "selfTransfer", amountMinor: 9_999 }),
      transaction({ merchantName: "Cafe", type: "adjustment", amountMinor: 9_999 }),
      transaction({ merchantName: "Cafe", amountMinor: 9_999, isLendingRepayment: true }),
      transaction({ merchantName: "Cafe", amountMinor: 9_999, isCardPaymentSettlement: true }),
    ]);

    expect(result).toEqual([
      {
        name: "Cafe",
        transactionCount: 3,
        spendMinor: 600,
        incomeMinor: 200,
        netMinor: -400,
      },
      { name: "Other", transactionCount: 1, spendMinor: 50, incomeMinor: 0, netMinor: -50 },
    ]);
  });
});

describe("derived UPI app totals", () => {
  it("counts flow records once, uses effective spend and sorts ties deterministically", () => {
    const result = derivedUpiApps([
      transaction({
        upiApp: "GPay",
        amountMinor: 10_000,
        isSplit: true,
        myPortionMinor: 2_500,
      }),
      transaction({ upiApp: " GPay ", type: "taxAndFee", amountMinor: 500 }),
      transaction({ upiApp: "GPay", type: "income", amountMinor: 700 }),
      transaction({ upiApp: "PhonePe", amountMinor: 3_000 }),
      transaction({ upiApp: " ", amountMinor: 9_999 }),
      transaction({ upiApp: "GPay", type: "cashWithdrawal", amountMinor: 9_999 }),
      transaction({ upiApp: "GPay", amountMinor: 9_999, isCardPaymentSettlement: true }),
    ]);

    expect(result).toEqual([
      { name: "GPay", transactionCount: 3, spendMinor: 3_000 },
      { name: "PhonePe", transactionCount: 1, spendMinor: 3_000 },
    ]);
  });
});

describe("master-data editing rules", () => {
  it("normalizes known-app whitespace without silently reordering or deduplicating entries", () => {
    const serialized = " Google Pay \r\n\r\nPhonePe\nGoogle Pay\n";
    const list = knownListFromNewlines(serialized);

    expect(list).toEqual(["Google Pay", "PhonePe", "Google Pay"]);
    expect(newlinesFromList(list)).toBe("Google Pay\nPhonePe\nGoogle Pay");
    expect(newlinesFromList([" Google Pay ", "", "  ", "PhonePe"])).toBe("Google Pay\nPhonePe");
  });

  it("renames and clears only the selected normalized merchant without mutating the transaction", () => {
    const original = transaction({ merchantName: " Cafe " });

    expect(renameMerchant(original, "Cafe", " Bistro ")).toEqual({ merchantName: "Bistro" });
    expect(renameMerchant(original, "Other", "Bistro")).toBeNull();
    expect(renameMerchant(original, "Cafe", "  ")).toEqual({ merchantName: "" });
    expect(clearMerchant(original, " Cafe ")).toEqual({ merchantName: "" });
    expect(clearMerchant(original, "Other")).toBeNull();
    expect(original.merchantName).toBe(" Cafe ");
  });
});
