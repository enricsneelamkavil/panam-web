import type { TransactionType } from "@/domain/models/entities";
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
