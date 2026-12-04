import type { InstrumentType } from "@/domain/models/entities";
export const instrumentLabel: Record<InstrumentType, string> = {
  mutualFund: "Mutual fund",
  stock: "Stock",
  epf: "EPF",
  gold: "Gold",
  silver: "Silver",
  chitFund: "Chit fund",
  recurringDeposit: "Recurring deposit",
  platinum: "Platinum",
  other: "Other",
};
