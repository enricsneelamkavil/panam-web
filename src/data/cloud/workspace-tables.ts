import type { BackupEntities } from "../backup/v2";

export const workspaceTables = {
  accounts: "accounts",
  creditLimitGroups: "credit_limit_groups",
  categories: "categories",
  people: "people",
  transactions: "transactions",
  lendingEntries: "lending_entries",
  splitAllocations: "split_allocations",
  recurringPayments: "recurring_payments",
  recurringOccurrences: "recurring_occurrences",
  investments: "investments",
  investmentOccurrences: "investment_occurrences",
  creditCardEMIs: "credit_card_emis",
  emiInstallments: "emi_installments",
  loans: "loans",
  loanInstallments: "loan_installments",
  cardPayments: "card_payments",
} satisfies Record<keyof BackupEntities, string>;
