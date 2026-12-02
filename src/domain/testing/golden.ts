/** Fixed Phase 1 dataset with documented expected totals (golden fixture). */

import {
  account,
  category,
  creditCardEmi,
  emiInstallment,
  investment,
  investmentOccurrence,
  loan,
  loanInstallment,
  recurringOccurrence,
  recurringPayment,
  transaction,
} from "./factories";

export const goldenAccounts = [
  account({ id: "bank", name: "HDFC", type: "bank", balanceMinor: 10_000_000 }),
  account({ id: "cash", name: "Cash", type: "cash", balanceMinor: 500_000 }),
  account({ id: "wallet", name: "Wallet", type: "wallet", balanceMinor: 200_000 }),
  account({
    id: "card",
    name: "Visa",
    type: "creditCard",
    balanceMinor: 1_500_000,
    creditLimitMinor: 5_000_000,
    statementDay: 20,
    dueDay: 5,
  }),
];

export const goldenCategories = [
  category({ id: "rent-cat", name: "Rent" }),
  category({ id: "food-cat", name: "Food" }),
  category({ id: "fees-cat", name: "Fees" }),
];

export const goldenTransactions = [
  transaction({
    id: "tx-salary",
    type: "income",
    amountMinor: 8_000_000,
    localDate: "2026-12-01",
    accountId: "bank",
  }),
  transaction({
    id: "tx-rent",
    type: "expense",
    amountMinor: 2_000_000,
    localDate: "2026-12-02",
    accountId: "bank",
    categoryId: "rent-cat",
  }),
  transaction({
    id: "tx-dinner",
    type: "expense",
    amountMinor: 600_000,
    localDate: "2026-12-03",
    accountId: "bank",
    categoryId: "food-cat",
    isSplit: true,
    myPortionMinor: 200_000,
  }),
  transaction({
    id: "tx-refund",
    type: "refund",
    amountMinor: 100_000,
    localDate: "2026-12-04",
    accountId: "bank",
    categoryId: "food-cat",
  }),
  transaction({
    id: "tx-fee",
    type: "taxAndFee",
    amountMinor: 50_000,
    localDate: "2026-12-05",
    accountId: "bank",
    categoryId: "fees-cat",
  }),
  transaction({
    id: "tx-transfer",
    type: "selfTransfer",
    amountMinor: 1_000_000,
    localDate: "2026-12-06",
    accountId: "bank",
    toAccountId: "wallet",
  }),
  transaction({
    id: "tx-lending",
    type: "income",
    amountMinor: 500_000,
    localDate: "2026-12-07",
    accountId: "bank",
    isLendingRepayment: true,
  }),
  transaction({
    id: "tx-card-settlement",
    type: "expense",
    amountMinor: 300_000,
    localDate: "2026-12-08",
    accountId: "bank",
    isCardPaymentSettlement: true,
  }),
  transaction({
    id: "tx-adjustment",
    type: "adjustment",
    amountMinor: -100_000,
    localDate: "2026-12-09",
    accountId: "bank",
  }),
];

export const goldenRecurringPayments = [
  recurringPayment({ id: "rent", name: "Rent", expectedAmountMinor: 2_000_000 }),
  recurringPayment({ id: "internet", name: "Internet", expectedAmountMinor: 100_000 }),
];

export const goldenRecurringOccurrences = [
  recurringOccurrence({
    id: "rent-occ",
    parentId: "rent",
    dueDate: "2026-12-28",
    expectedAmountMinor: 2_000_000,
  }),
  recurringOccurrence({
    id: "internet-occ",
    parentId: "internet",
    dueDate: "2026-12-20",
    expectedAmountMinor: 100_000,
  }),
];

export const goldenInvestments = [
  investment({
    id: "sip",
    name: "Nifty SIP",
    isRecurring: true,
    cadence: "monthly",
    amountMinor: 500_000,
  }),
];

export const goldenInvestmentOccurrences = [
  investmentOccurrence({
    id: "sip-occ",
    parentId: "sip",
    dueDate: "2026-12-20",
    expectedAmountMinor: 500_000,
  }),
];

export const goldenEmis = [creditCardEmi({ id: "emi", name: "Phone", accountId: "card" })];

export const goldenEmiInstallments = [
  emiInstallment({
    id: "emi-occ",
    parentId: "emi",
    installmentNumber: 1,
    dueDate: "2026-12-25",
    amountMinor: 300_000,
  }),
];

export const goldenLoans = [
  loan({ id: "car", name: "Car loan", accountId: "bank", emiAmountMinor: 1_500_000 }),
];

export const goldenLoanInstallments = [
  loanInstallment({
    id: "loan-occ",
    parentId: "car",
    installmentNumber: 1,
    dueDate: "2026-12-18",
    amountMinor: 1_500_000,
  }),
];

export const GOLDEN_TODAY = "2026-12-15";

export const GOLDEN_EXPECTED = {
  incomeMinor: 8_000_000,
  grossExpenseMinor: 2_250_000,
  refundMinor: 100_000,
  netExpenseMinor: 2_150_000,
  categoryTotals: {
    "rent-cat": 2_000_000,
    "food-cat": 100_000,
    "fees-cat": 50_000,
  },
  availableMinor: 10_700_000,
  cardOutstandingMinor: 1_500_000,
  netWorthMinor: 9_200_000,
  monthlyBurnMinor: 2_150_000,
  safeToSpendMinor: 6_300_000,
  commitmentsMinor: 4_400_000,
  upcomingDuesMinor: 1_600_000,
  outlookMinor: 4_100_000,
} as const;
