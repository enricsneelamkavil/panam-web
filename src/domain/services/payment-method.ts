import type { Account, AccountType, PaymentMethod } from "../models/entities";

export const PAYMENT_METHODS: readonly PaymentMethod[] = [
  "cash",
  "upi",
  "card",
  "netBanking",
  "wallet",
  "other",
];

export const PAYMENT_METHOD_LABEL: Record<PaymentMethod, string> = {
  cash: "Cash",
  upi: "UPI",
  card: "Card",
  netBanking: "Net Banking",
  wallet: "Wallet",
  other: "Other",
};

/**
 * Display label for a payment method, reusing the same mapping + casing as the
 * payment method selector. `netBanking` renders as "Bank" in the selector.
 */
export function paymentMethodLabel(method: PaymentMethod): string {
  return method === "netBanking" ? "Bank" : PAYMENT_METHOD_LABEL[method];
}

/**
 * Payment-method/account compatibility is a UX guardrail only; persistence does
 * not reject incompatible methods (`docs/05-business-logic.md` §3.2).
 */
export function isPaymentMethodCompatible(method: PaymentMethod, account: Account): boolean {
  const type: AccountType = account.type;
  switch (method) {
    case "cash":
      return type === "cash";
    case "card":
      return type === "creditCard" || (type === "bank" && account.network !== undefined);
    case "netBanking":
      return type === "bank";
    case "wallet":
      return type === "wallet";
    case "upi":
      return type === "bank" || (type === "creditCard" && account.network === "rupay");
    case "other":
      return true;
  }
}

export function compatibleAccounts(method: PaymentMethod, accounts: readonly Account[]): Account[] {
  return accounts.filter((account) => isPaymentMethodCompatible(method, account));
}
