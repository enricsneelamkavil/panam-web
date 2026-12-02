/**
 * Test-only entity builders. Not part of the domain surface and excluded from
 * coverage; every field is explicit so tests stay readable.
 */

import type {
  Account,
  CardPayment,
  Category,
  CreditCardEMI,
  EMIInstallment,
  Investment,
  InvestmentOccurrence,
  LendingEntry,
  Loan,
  LoanInstallment,
  MoneyEvent,
  Person,
  RecurringOccurrence,
  RecurringPayment,
  Transaction,
} from "../models/entities";

let nextId = 1;

export function testId(prefix = "00000000-0000-4000-8000"): string {
  const suffix = String(nextId).padStart(12, "0");
  nextId += 1;
  return `${prefix}-${suffix}`;
}

const BASE = { createdAt: 1_700_000_000_000, updatedAt: 1_700_000_000_000, deviceId: "test" };

export function account(overrides: Partial<Account> = {}): Account {
  return {
    ...BASE,
    id: overrides.id ?? testId(),
    name: "Account",
    type: "bank",
    balanceMinor: 0,
    ...overrides,
  };
}

export function category(overrides: Partial<Category> = {}): Category {
  return {
    ...BASE,
    id: overrides.id ?? testId(),
    name: "Category",
    icon: "circle",
    isPreset: false,
    colorIndex: 0,
    ...overrides,
  };
}

export function person(overrides: Partial<Person> = {}): Person {
  return { ...BASE, id: overrides.id ?? testId(), name: "Person", ...overrides };
}

export function transaction(overrides: Partial<Transaction> = {}): Transaction {
  return {
    ...BASE,
    id: overrides.id ?? testId(),
    amountMinor: 10_000,
    occurredAt: 1_700_000_000_000,
    localDate: "2026-12-01",
    note: "",
    type: "expense",
    isSplit: false,
    isLendingRepayment: false,
    isCardPaymentSettlement: false,
    ...overrides,
  };
}

export function recurringPayment(overrides: Partial<RecurringPayment> = {}): RecurringPayment {
  return {
    ...BASE,
    id: overrides.id ?? testId(),
    name: "Rent",
    expectedAmountMinor: 20_000,
    cadence: "monthly",
    startDate: "2026-01-01",
    isSubscription: false,
    isActive: true,
    autopayEnabled: false,
    isIncome: false,
    isPaused: false,
    ...overrides,
  };
}

export function recurringOccurrence(
  overrides: Partial<RecurringOccurrence> = {},
): RecurringOccurrence {
  return {
    ...BASE,
    id: overrides.id ?? testId(),
    dueDate: "2026-12-01",
    expectedAmountMinor: 20_000,
    isPaid: false,
    isBounced: false,
    ...overrides,
  };
}

export function investment(overrides: Partial<Investment> = {}): Investment {
  return {
    ...BASE,
    id: overrides.id ?? testId(),
    instrumentType: "mutualFund",
    name: "Index Fund",
    amountMinor: 50_000,
    date: "2026-01-01",
    note: "",
    isRecurring: false,
    isActive: true,
    isPaused: false,
    autopayEnabled: false,
    priorAmountMinor: 0,
    ...overrides,
  };
}

export function investmentOccurrence(
  overrides: Partial<InvestmentOccurrence> = {},
): InvestmentOccurrence {
  return {
    ...BASE,
    id: overrides.id ?? testId(),
    dueDate: "2026-12-01",
    expectedAmountMinor: 50_000,
    isContributed: false,
    isBounced: false,
    isPaused: false,
    ...overrides,
  };
}

export function creditCardEmi(overrides: Partial<CreditCardEMI> = {}): CreditCardEMI {
  return {
    ...BASE,
    id: overrides.id ?? testId(),
    name: "Phone",
    principalAmountMinor: 120_000,
    monthlyAmountMinor: 10_000,
    tenureMonths: 12,
    startDate: "2026-01-31",
    isActive: true,
    ...overrides,
  };
}

export function emiInstallment(overrides: Partial<EMIInstallment> = {}): EMIInstallment {
  return {
    ...BASE,
    id: overrides.id ?? testId(),
    installmentNumber: 1,
    dueDate: "2026-01-31",
    amountMinor: 10_000,
    isPaid: false,
    ...overrides,
  };
}

export function loan(overrides: Partial<Loan> = {}): Loan {
  return {
    ...BASE,
    id: overrides.id ?? testId(),
    name: "Car loan",
    principalAmountMinor: 500_000,
    emiAmountMinor: 10_000,
    tenureMonths: 60,
    startDate: "2026-01-31",
    isActive: true,
    ...overrides,
  };
}

export function loanInstallment(overrides: Partial<LoanInstallment> = {}): LoanInstallment {
  return {
    ...BASE,
    id: overrides.id ?? testId(),
    installmentNumber: 1,
    dueDate: "2026-01-31",
    amountMinor: 10_000,
    isPaid: false,
    ...overrides,
  };
}

export function lendingEntry(overrides: Partial<LendingEntry> = {}): LendingEntry {
  return {
    ...BASE,
    id: overrides.id ?? testId(),
    amountMinor: 10_000,
    occurredAt: 1_700_000_000_000,
    localDate: "2026-12-01",
    note: "",
    kind: "lent",
    ...overrides,
  };
}

export function cardPayment(overrides: Partial<CardPayment> = {}): CardPayment {
  return {
    ...BASE,
    id: overrides.id ?? testId(),
    type: "billPayment",
    amountMinor: 100_000,
    extraUnloggedAmountMinor: 0,
    date: "2026-12-01",
    note: "",
    ...overrides,
  };
}

export function moneyEvent(overrides: Partial<MoneyEvent> = {}): MoneyEvent {
  return {
    ...BASE,
    id: overrides.id ?? testId(),
    type: "expense",
    amountMinor: 10_000,
    occurredAt: 1_700_000_000_000,
    localDate: "2026-12-01",
    note: "",
    isSplit: false,
    sourceType: "transaction",
    sourceId: overrides.sourceId ?? testId(),
    tokens: [],
    ...overrides,
  };
}
