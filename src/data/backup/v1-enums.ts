/**
 * v1 backup enum maps — `09` §14, `03` §5.
 *
 * iOS `Codable` encodes several enums as their Swift raw values
 * (`"Self Transfer"`, `"UPI"`, `"Diners Club"`, …) while others serialize as
 * plain lowercase cases that already match the web unions. This module holds
 * both directions so the importer (`v1-codec.ts`) and the exporters
 * (`v1-export.ts`) stay byte-compatible with `DriveBackupManager`:
 *
 * - `V1_*` maps: iOS raw value → web union member (import);
 * - `TO_V1_*` maps: web union member → iOS raw value (export).
 *
 * Every import lookup treats an unknown raw value as a field-level error
 * (never a silent default); every export lookup throws because an unmapped
 * web value means the model and this table have drifted apart.
 */

import type {
  AccountType,
  Cadence,
  CardNetwork,
  CardPaymentType,
  InstrumentType,
  LendingKind,
  PaymentMethod,
  TransactionType,
} from "@/domain/models/entities";

/* ------------------------------------------------------------------ */
/* iOS raw value → web union (import)                                  */
/* ------------------------------------------------------------------ */

export const V1_ACCOUNT_TYPE: Record<string, AccountType> = {
  bank: "bank",
  cash: "cash",
  wallet: "wallet",
  creditCard: "creditCard",
};

export const V1_CARD_NETWORK: Record<string, CardNetwork> = {
  Visa: "visa",
  Mastercard: "mastercard",
  RuPay: "rupay",
  Amex: "amex",
  "Diners Club": "diners",
};

export const V1_TRANSACTION_TYPE: Record<string, TransactionType> = {
  income: "income",
  expense: "expense",
  "Self Transfer": "selfTransfer",
  refund: "refund",
  "Cash Withdrawal": "cashWithdrawal",
  interest: "interest",
  dividend: "dividend",
  "Tax and Fee": "taxAndFee",
  adjustment: "adjustment",
};

export const V1_PAYMENT_METHOD: Record<string, PaymentMethod> = {
  Cash: "cash",
  UPI: "upi",
  Card: "card",
  "Net Banking": "netBanking",
  Wallet: "wallet",
  Other: "other",
};

export const V1_CADENCE: Record<string, Cadence> = {
  daily: "daily",
  monthly: "monthly",
  quarterly: "quarterly",
  halfYearly: "halfYearly",
  yearly: "yearly",
};

export const V1_INSTRUMENT_TYPE: Record<string, InstrumentType> = {
  mutualFund: "mutualFund",
  stock: "stock",
  epf: "epf",
  gold: "gold",
  silver: "silver",
  chitFund: "chitFund",
  recurringDeposit: "recurringDeposit",
  platinum: "platinum",
  other: "other",
};

export const V1_LENDING_KIND: Record<string, LendingKind> = {
  lent: "lent",
  repaymentReceived: "repaymentReceived",
  borrowed: "borrowed",
  repaymentMade: "repaymentMade",
};

export const V1_CARD_PAYMENT_TYPE: Record<string, CardPaymentType> = {
  "Bill Payment": "billPayment",
  "Cash Advance": "cashAdvance",
};

/* ------------------------------------------------------------------ */
/* Web union → iOS raw value (export)                                 */
/* ------------------------------------------------------------------ */

function invert<T extends string>(forward: Record<string, T>): Record<T, string> {
  const backward = {} as Record<T, string>;
  for (const [raw, value] of Object.entries(forward)) {
    backward[value] = raw;
  }
  return backward;
}

export const TO_V1_ACCOUNT_TYPE = invert(V1_ACCOUNT_TYPE);
export const TO_V1_CARD_NETWORK = invert(V1_CARD_NETWORK);
export const TO_V1_TRANSACTION_TYPE = invert(V1_TRANSACTION_TYPE);
export const TO_V1_PAYMENT_METHOD = invert(V1_PAYMENT_METHOD);
export const TO_V1_CADENCE = invert(V1_CADENCE);
export const TO_V1_INSTRUMENT_TYPE = invert(V1_INSTRUMENT_TYPE);
export const TO_V1_LENDING_KIND = invert(V1_LENDING_KIND);
export const TO_V1_CARD_PAYMENT_TYPE = invert(V1_CARD_PAYMENT_TYPE);
