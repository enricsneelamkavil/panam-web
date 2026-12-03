/**
 * Pure account-draft validation (FP-2 Accounts).
 *
 * No invented behavior: mirrors documented account fields (`docs/13` Module 2,
 * `docs/03-data-models.md`). Money is integer paise; credit-card balance is
 * positive debt. Only-one-cash is enforced in the repository (needs storage).
 */

import { err, ok, validationError, type Result } from "@/lib/result";

import { isPaise, type Paise } from "../money";
import type { AccountType, CardNetwork, Draft, Account, LocalDate } from "../models/entities";
import { isLocalDate } from "../dates";

export const ACCOUNT_TYPES: readonly AccountType[] = ["bank", "cash", "wallet", "creditCard"];
export const CARD_NETWORKS: readonly CardNetwork[] = [
  "visa",
  "mastercard",
  "rupay",
  "amex",
  "diners",
];

/** Raw account fields before validation; money already in integer paise. */
export type AccountDraftInput = {
  readonly name: string;
  readonly type: AccountType;
  readonly balanceMinor: Paise;
  readonly creditLimitMinor?: Paise | undefined;
  readonly statementDay?: number | undefined;
  readonly dueDay?: number | undefined;
  readonly network?: CardNetwork | undefined;
  readonly annualFeeMinor?: Paise | undefined;
  readonly feeWaiverSpendTargetMinor?: Paise | undefined;
  readonly feeYearStartDate?: LocalDate | undefined;
  readonly lastFourDigits?: string | undefined;
  readonly statementFetchDay?: number | undefined;
};

export function isAccountType(value: string): value is AccountType {
  return (ACCOUNT_TYPES as readonly string[]).includes(value);
}

export function isCardNetwork(value: string): value is CardNetwork {
  return (CARD_NETWORKS as readonly string[]).includes(value);
}

function invalidDay(field: string): Result<never> {
  return err(validationError(`account.${field}.invalid`, `${field} must be a whole number 1–31.`, field));
}

function checkDay(value: number | undefined, field: string): Result<number | undefined> {
  if (value === undefined) return ok(undefined);
  if (!Number.isInteger(value) || value < 1 || value > 31) return invalidDay(field);
  return ok(value);
}

function checkPaise(value: Paise | undefined, field: string): Result<Paise | undefined> {
  if (value === undefined) return ok(undefined);
  if (!isPaise(value)) {
    return err(validationError(`account.${field}.invalid`, `${field} must be a whole amount.`, field));
  }
  return ok(value);
}

function checkPaiseNonNeg(value: Paise | undefined, field: string): Result<Paise | undefined> {
  if (value === undefined) return ok(undefined);
  if (!isPaise(value) || value < 0) {
    return err(validationError(`account.${field}.invalid`, `${field} must be a whole, non-negative amount.`, field));
  }
  return ok(value);
}

/**
 * Validates a draft. Credit-card-only fields are dropped for non-card accounts.
 * Last-four digits are matching-only and never required.
 */
export function validateAccountDraft(input: AccountDraftInput): Result<Draft<Account>> {
  const name = input.name.trim();
  if (name.length === 0) {
    return err(validationError("account.name.required", "Account name is required.", "name"));
  }
  if (!isAccountType(input.type)) {
    return err(validationError("account.type.invalid", "Unknown account type.", "type"));
  }
  if (!isPaise(input.balanceMinor)) {
    return err(
      validationError("account.balance.invalid", "Balance must be a whole amount.", "balanceMinor"),
    );
  }

  const isCard = input.type === "creditCard";

  const creditLimit = checkPaiseNonNeg(isCard ? input.creditLimitMinor : undefined, "creditLimitMinor");
  if (!creditLimit.ok) return creditLimit;
  const annualFee = checkPaiseNonNeg(isCard ? input.annualFeeMinor : undefined, "annualFeeMinor");
  if (!annualFee.ok) return annualFee;
  const feeWaiver = checkPaiseNonNeg(
    isCard ? input.feeWaiverSpendTargetMinor : undefined,
    "feeWaiverSpendTargetMinor",
  );
  if (!feeWaiver.ok) return feeWaiver;

  const statementDay = checkDay(isCard ? input.statementDay : undefined, "statementDay");
  if (!statementDay.ok) return statementDay;
  const dueDay = checkDay(isCard ? input.dueDay : undefined, "dueDay");
  if (!dueDay.ok) return dueDay;
  const statementFetchDay = checkDay(isCard ? input.statementFetchDay : undefined, "statementFetchDay");
  if (!statementFetchDay.ok) return statementFetchDay;

  let network: CardNetwork | undefined;
  if (isCard && input.network !== undefined) {
    if (!isCardNetwork(input.network)) {
      return err(validationError("account.network.invalid", "Unknown card network.", "network"));
    }
    network = input.network;
  }

  let feeYearStartDate: LocalDate | undefined;
  if (isCard && input.feeYearStartDate !== undefined && input.feeYearStartDate.trim() !== "") {
    const value = input.feeYearStartDate.trim();
    if (!isLocalDate(value)) {
      return err(
        validationError("account.feeYearStartDate.invalid", "Fee-year start must be a valid date.", "feeYearStartDate"),
      );
    }
    feeYearStartDate = value;
  }

  let lastFourDigits: string | undefined;
  if (isCard && input.lastFourDigits !== undefined && input.lastFourDigits.trim() !== "") {
    const digits = input.lastFourDigits.trim();
    lastFourDigits = digits;
  }

  const draft: Draft<Account> = { name, type: input.type, balanceMinor: input.balanceMinor };
  if (isCard) {
    if (creditLimit.value !== undefined) draft.creditLimitMinor = creditLimit.value;
    if (statementDay.value !== undefined) draft.statementDay = statementDay.value;
    if (dueDay.value !== undefined) draft.dueDay = dueDay.value;
    if (network !== undefined) draft.network = network;
    if (annualFee.value !== undefined) draft.annualFeeMinor = annualFee.value;
    if (feeWaiver.value !== undefined) draft.feeWaiverSpendTargetMinor = feeWaiver.value;
    if (feeYearStartDate !== undefined) draft.feeYearStartDate = feeYearStartDate;
    if (lastFourDigits !== undefined) draft.lastFourDigits = lastFourDigits;
    if (statementFetchDay.value !== undefined) draft.statementFetchDay = statementFetchDay.value;
  }

  return ok(draft);
}
