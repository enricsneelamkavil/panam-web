import type { Transaction, TransactionType } from "@/domain/models/entities";
export const TYPE_LABEL: Record<TransactionType, string> = {
  income: "Income",
  expense: "Expense",
  selfTransfer: "Self transfer",
  refund: "Refund",
  cashWithdrawal: "Cash withdrawal",
  interest: "Interest",
  dividend: "Dividend",
  taxAndFee: "Tax and fee",
  adjustment: "Adjustment",
};

export function transactionTypeLabel(transaction: Transaction): string {
  if (transaction.investmentDisposal) return "Investment proceeds";
  return transaction.investmentPurchase ? "Investment purchase" : TYPE_LABEL[transaction.type];
}
