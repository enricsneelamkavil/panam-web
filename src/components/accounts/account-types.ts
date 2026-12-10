import type { AccountType } from "@/domain/models/entities";

export const ACCOUNT_TYPE_ORDER: readonly AccountType[] = ["bank", "cash", "wallet", "creditCard"];

export const ACCOUNT_TYPE_LABEL: Record<AccountType, string> = {
  bank: "Bank",
  cash: "Cash",
  wallet: "Wallet",
  creditCard: "Credit card",
};

export const CARD_NETWORK_LABEL: Record<string, string> = {
  visa: "Visa",
  mastercard: "Mastercard",
  rupay: "RuPay",
  amex: "Amex",
  diners: "Diners Club",
};

export function accountTypeLabel(type: AccountType): string {
  return ACCOUNT_TYPE_LABEL[type];
}
