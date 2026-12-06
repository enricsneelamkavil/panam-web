import { describe, expect, it } from "vitest";

import { validateAccountDraft } from "./account-validation";

describe("validateAccountDraft", () => {
  it("requires a non-empty name", () => {
    expect(validateAccountDraft({ name: "  ", type: "bank", balanceMinor: 0 }).ok).toBe(false);
  });

  it("supports the four account types only", () => {
    for (const type of ["bank", "cash", "wallet", "creditCard"] as const) {
      expect(validateAccountDraft({ name: "A", type, balanceMinor: 0 }).ok).toBe(true);
    }
    // @ts-expect-error invalid type
    expect(validateAccountDraft({ name: "A", type: "loan", balanceMinor: 0 }).ok).toBe(false);
  });

  it("requires integer paise balance", () => {
    expect(validateAccountDraft({ name: "A", type: "bank", balanceMinor: 1.5 }).ok).toBe(false);
    expect(validateAccountDraft({ name: "A", type: "bank", balanceMinor: 100 }).ok).toBe(true);
    // credit card positive = debt; signed allowed
    expect(validateAccountDraft({ name: "Card", type: "creditCard", balanceMinor: 5000 }).ok).toBe(
      true,
    );
  });

  it("validates card days 1–31", () => {
    const base = { name: "Card", type: "creditCard" as const, balanceMinor: 0 };
    expect(validateAccountDraft({ ...base, statementDay: 31 }).ok).toBe(true);
    expect(validateAccountDraft({ ...base, statementDay: 0 }).ok).toBe(false);
    expect(validateAccountDraft({ ...base, statementDay: 32 }).ok).toBe(false);
    expect(validateAccountDraft({ ...base, dueDay: 1.5 }).ok).toBe(false);
    expect(validateAccountDraft({ ...base, statementFetchDay: 45 }).ok).toBe(false);
  });

  it("validates credit-card details and optional bank debit-card network", () => {
    const card = validateAccountDraft({
      name: "Card",
      type: "creditCard",
      balanceMinor: 0,
      network: "visa",
      annualFeeMinor: 50000,
      feeWaiverSpendTargetMinor: 1000000,
      feeYearStartDate: "2026-06-01",
      lastFourDigits: "1234",
      creditLimitMinor: 500000,
    });
    expect(card.ok).toBe(true);
    if (card.ok) {
      expect(card.value.network).toBe("visa");
      expect(card.value.lastFourDigits).toBe("1234");
    }
    expect(
      validateAccountDraft({
        name: "Card",
        type: "creditCard",
        balanceMinor: 0,
        network: "x" as never,
      }).ok,
    ).toBe(false);
    expect(
      validateAccountDraft({
        name: "Card",
        type: "creditCard",
        balanceMinor: 0,
        feeYearStartDate: "2026-13-01",
      }).ok,
    ).toBe(false);

    const bank = validateAccountDraft({
      name: "B",
      type: "bank",
      balanceMinor: 0,
      network: "visa",
    });
    expect(bank.ok).toBe(true);
    if (bank.ok) expect(bank.value.network).toBe("visa");
  });

  it("does not display or require last-four digits", () => {
    const r = validateAccountDraft({ name: "Card", type: "creditCard", balanceMinor: 0 });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.lastFourDigits).toBeUndefined();
  });
});
