import { describe, expect, it } from "vitest";
import type { Account, Category } from "../models/entities";
import { parseReceiptText, parseSmartTransaction } from "./transactionParser";
const account = {
  id: "a",
  name: "Synthetic bank",
  type: "bank",
  lastFourDigits: "1234",
  balanceMinor: 0,
  createdAt: 0,
  updatedAt: 0,
  deviceId: "t",
} as Account;
const category = {
  id: "meal",
  name: "Meal",
  createdAt: 0,
  updatedAt: 0,
  deviceId: "t",
} as Category;
const context = {
  accounts: [account],
  categories: [category],
  transactions: [],
  knownUPIApps: ["Google Pay"],
};
describe("deterministic smart transaction parser", () => {
  it("extracts integer paise/date/merchant/category/account/payment/UPI without writes", () => {
    const d = parseSmartTransaction(
      "spent ₹123.45 at Meal on 2026-01-15 via Google Pay",
      context,
      "voice",
    );
    expect(d.amountMinor).toBe(12345);
    expect(d.localDate).toBe("2026-01-15");
    expect(d.merchantName).toBe("Meal");
    expect(d.categoryId).toBe("meal");
    expect(d.accountId).toBe("a");
    expect(d.paymentMethod).toBe("upi");
    expect(d.upiApp).toBe("Google Pay");
  });
  it("does not fabricate missing fields", () => {
    const d = parseSmartTransaction("hello world", context);
    expect(d.amountMinor).toBeUndefined();
    expect(d.localDate).toBeUndefined();
    expect(d.merchantName).toBeUndefined();
    expect(d.categoryId).toBeUndefined();
    expect(d.accountId).toBe("a");
  });
  it("prefers clearly identified receipt totals and does not use subtotal/tax", () => {
    const d = parseReceiptText(
      "CAFE\nSubtotal 100.00\nTax 5.00\nGRAND TOTAL 123.45\nDate 2026-01-15",
      context,
    );
    expect(d.amountMinor).toBe(12345);
    expect(d.type).toBe("expense");
  });
  it("leaves amount absent on OCR failure/empty text", () => {
    expect(parseReceiptText("", context).amountMinor).toBeUndefined();
    expect(parseReceiptText("garbage no total", context).amountMinor).toBeUndefined();
  });
});
