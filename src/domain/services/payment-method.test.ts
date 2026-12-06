import { describe, expect, it } from "vitest";
import type { Account } from "../models/entities";
import { compatibleAccounts, isPaymentMethodCompatible } from "./payment-method";

function acc(over: Partial<Account>): Account {
  return {
    id: "a",
    createdAt: 1,
    updatedAt: 1,
    deviceId: "t",
    name: "a",
    type: "bank",
    balanceMinor: 0,
    ...over,
  };
}

describe("payment-method compatibility (FP-TX-020)", () => {
  it("filters accounts; UX guardrail only", () => {
    expect(isPaymentMethodCompatible("cash", acc({ type: "cash" }))).toBe(true);
    expect(isPaymentMethodCompatible("cash", acc({ type: "bank" }))).toBe(false);
    expect(isPaymentMethodCompatible("card", acc({ type: "creditCard" }))).toBe(true);
    expect(isPaymentMethodCompatible("card", acc({ type: "bank" }))).toBe(false);
    expect(isPaymentMethodCompatible("card", acc({ type: "bank", network: "visa" }))).toBe(true);
    expect(
      isPaymentMethodCompatible("upi", acc({ type: "creditCard", name: "RuPay issuer" })),
    ).toBe(false);
    expect(isPaymentMethodCompatible("netBanking", acc({ type: "bank" }))).toBe(true);
    expect(isPaymentMethodCompatible("wallet", acc({ type: "wallet" }))).toBe(true);
    expect(isPaymentMethodCompatible("other", acc({ type: "cash" }))).toBe(true);
    // UPI: bank + RuPay credit card
    expect(isPaymentMethodCompatible("upi", acc({ type: "bank" }))).toBe(true);
    expect(isPaymentMethodCompatible("upi", acc({ type: "creditCard", network: "rupay" }))).toBe(
      true,
    );
    expect(isPaymentMethodCompatible("upi", acc({ type: "creditCard", network: "visa" }))).toBe(
      false,
    );
    expect(
      compatibleAccounts("cash", [acc({ type: "cash" }), acc({ type: "bank", id: "b" })]).length,
    ).toBe(1);
  });
});
