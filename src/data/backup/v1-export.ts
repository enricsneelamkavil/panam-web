/**
 * v1-compatible exporter — `09` §14.2: "Exactly the iOS mirror shape".
 *
 * Produces the same JSON `DriveBackupManager` writes so a web export can be
 * restored into the iOS app:
 *
 * - field-for-field parity with the `*Backup` structs (web-only extensions
 *   such as `colorIndex`, `statementFetchDay`, `paymentMethodsRaw`,
 *   `isBounced`, `currentValue` are **omitted** — iOS cannot decode them
 *   into its structs' meaning, and `09` §14.1 documents what importing such
 *   a file defaults to);
 * - money as rupees (`paise / 100`), instants as seconds-precision UTC
 *   ISO-8601 (iOS `ISO8601DateFormatter` writes no fractional seconds);
 * - `LocalDate` fields as the iOS encoding: the IST day's start instant,
 *   which `.iso8601` writes as a UTC timestamp of the previous evening —
 *   `toLocalDate` on import maps it back to the same day;
 * - enum raw values via `TO_V1_*` (`v1-enums.ts`), which throw on an
 *   unmapped web value because that means the tables drifted apart;
 * - keys sorted (`json.ts`), arrays in primary-key order.
 *
 * `events` are a derived projection (`D-01`) and are never exported; both
 * codecs rebuild them (`09` §14.1).
 */

import { startOfLocalDayInstant } from "@/domain/dates";
import { toRupees } from "@/domain/money";
import type {
  Account,
  CardPayment,
  Category,
  CreditCardEMI,
  EMIInstallment,
  Instant,
  Investment,
  InvestmentOccurrence,
  LendingEntry,
  Loan,
  LoanInstallment,
  Person,
  RecurringOccurrence,
  RecurringPayment,
  SplitAllocation,
  Transaction,
} from "@/domain/models/entities";
import { defaultSettings, type Settings } from "@/domain/models/supporting";

import { ENTITY_STORES, type PanamDatabase } from "../db/schema";
import { sortedStringify } from "./json";
import {
  TO_V1_ACCOUNT_TYPE,
  TO_V1_CARD_NETWORK,
  TO_V1_CARD_PAYMENT_TYPE,
  TO_V1_CADENCE,
  TO_V1_INSTRUMENT_TYPE,
  TO_V1_LENDING_KIND,
  TO_V1_PAYMENT_METHOD,
  TO_V1_TRANSACTION_TYPE,
} from "./v1-enums";

export type V1ExportOptions = {
  /** `exportedAt` timestamp (epoch ms). Defaults to now. */
  now?: Instant;
};

/** Serialises the whole database as a v1 backup file. */
export async function exportV1Backup(
  db: PanamDatabase,
  options: V1ExportOptions = {},
): Promise<string> {
  const exportedAt = options.now ?? Date.now();
  const [
    accounts,
    creditLimitGroups,
    categories,
    transactions,
    people,
    recurringPayments,
    recurringOccurrences,
    investments,
    investmentOccurrences,
    lendingEntries,
    splitAllocations,
    creditCardEMIs,
    emiInstallments,
    cardPayments,
    loans,
    loanInstallments,
    settings,
  ] = await db.transaction("r", [...ENTITY_STORES, "settings"], () => Promise.all([
    db.accounts.toArray(),
    db.creditLimitGroups.count(),
    db.categories.toArray(),
    db.transactions.toArray(),
    db.people.toArray(),
    db.recurringPayments.toArray(),
    db.recurringOccurrences.toArray(),
    db.investments.toArray(),
    db.investmentOccurrences.toArray(),
    db.lendingEntries.toArray(),
    db.splitAllocations.toArray(),
    db.creditCardEMIs.toArray(),
    db.emiInstallments.toArray(),
    db.cardPayments.toArray(),
    db.loans.toArray(),
    db.loanInstallments.toArray(),
    db.settings.get("app"),
  ]));

  if (transactions.some(({ financialImportEvidence }) => financialImportEvidence?.length))
    throw new Error(
      "V1 export cannot preserve approved financial import evidence. Use V2 export instead.",
    );

  // V1 cannot represent M4 investment purchase provenance (`investmentPurchase`).
  // Exporting such transactions to V1 would lose the purchase link, causing the
  // funded debit to be reclassified as consumption on restore (double-counting
  // against investment lots). Refuse V1 export and direct the user to V2.
  if (investments.some(({ transfers }) => transfers?.length))
    throw new Error("V1 export is not available for confirmed investment transfers. Use V2 export instead.");
  if (
    investments.some(({ disposals }) => disposals?.length) ||
    transactions.some(({ investmentDisposal }) => investmentDisposal)
  ) {
    throw new Error(
      "V1 export is not available for confirmed investment disposals. Use V2 export instead.",
    );
  }

  const purchaseTxns = transactions.filter((t) => t.investmentPurchase !== undefined);
  if (purchaseTxns.length > 0 ||
      investments.some(({ acquisition }) => acquisition?.lots.some(({ sourceEvidence }) => sourceEvidence?.startsWith("demat:")))) {
    throw new Error(
      "V1 export is not available: this workspace contains investment purchases whose " +
        "provenance cannot be represented in v1. Use v2 export instead.",
    );
  }

  // V1 cannot represent M6 investment distribution evidence (dividends, fees,
  // taxes), actual withholding, dividend reinvestment lots, or funded/linked
  // proceeds. Exporting such evidence to V1 would silently drop the
  // distribution, its reciprocal transaction link, or the reinvestment lot,
  // corrupting the holding's basis and returns on restore. Refuse V1 export
  // and direct the user to V2.
  if (
    investments.some(({ distributions }) => distributions?.length) ||
    transactions.some(({ investmentDistribution }) => investmentDistribution)
  ) {
    throw new Error(
      "V1 export is not available for confirmed investment distributions. Use V2 export instead.",
    );
  }

  // V1 cannot represent shared credit-limit groups (`Account.creditLimitGroupId`).
  // Exporting such accounts to V1 would lose the group membership, silently
  // converting shared facilities into independent limits and corrupting
  // portfolio utilisation. Refuse V1 export and direct the user to V2.
  if (creditLimitGroups || accounts.some((account) => account.creditLimitGroupId !== undefined)) {
    throw new Error(
      "V1 export is not available for shared credit-limit groups. Use V2 export instead.",
    );
  }

  const payload = {
    version: 1,
    exportedAt: v1Instant(exportedAt),
    accounts: accounts.map(accountRow),
    categories: categories.map(categoryRow),
    transactions: transactions.map(transactionRow),
    people: people.map(personRow),
    recurringPayments: recurringPayments.map(recurringPaymentRow),
    recurringOccurrences: recurringOccurrences.map(recurringOccurrenceRow),
    investments: investments.map(investmentRow),
    investmentOccurrences: investmentOccurrences.map(investmentOccurrenceRow),
    lendingEntries: lendingEntries.map(lendingEntryRow),
    creditCardEMIs: creditCardEMIs.map(creditCardEmiRow),
    emiInstallments: emiInstallments.map(emiInstallmentRow),
    cardPayments: cardPayments.map(cardPaymentRow),
    splitAllocations: splitAllocations.map(splitAllocationRow),
    loans: loans.map(loanRow),
    loanInstallments: loanInstallments.map(loanInstallmentRow),
    settings: settingsRow(settings ?? defaultSettings(exportedAt)),
  };

  return sortedStringify(payload);
}

/* ------------------------------------------------------------------ */
/* Value encoders                                                      */
/* ------------------------------------------------------------------ */

/** iOS `.iso8601`: UTC, seconds precision, no fractional part. */
function v1Instant(ms: number): string {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** `LocalDate` → the iOS encoding (IST day start as a UTC instant). */
function v1Date(date: string): string {
  return v1Instant(startOfLocalDayInstant(date));
}

function v1Money(minor: number): number {
  return toRupees(minor);
}

function enumRaw<V extends string>(map: Record<V, string>, value: V): string {
  const raw = map[value];
  if (raw === undefined) {
    throw new Error(`v1 export: unmapped enum value ${String(value)}`);
  }
  return raw;
}

/* ------------------------------------------------------------------ */
/* Row mappers (field lists mirror DriveBackupManager.swift)           */
/* ------------------------------------------------------------------ */

function accountRow(a: Account): Record<string, unknown> {
  return {
    backupID: a.id,
    name: a.name,
    type: enumRaw(TO_V1_ACCOUNT_TYPE, a.type),
    balance: v1Money(a.balanceMinor),
    creditLimit: a.creditLimitMinor === undefined ? undefined : v1Money(a.creditLimitMinor),
    statementDay: a.statementDay,
    dueDay: a.dueDay,
    network: a.network === undefined ? undefined : enumRaw(TO_V1_CARD_NETWORK, a.network),
    annualFeeAmount: a.annualFeeMinor === undefined ? undefined : v1Money(a.annualFeeMinor),
    feeWaiverSpendTarget:
      a.feeWaiverSpendTargetMinor === undefined ? undefined : v1Money(a.feeWaiverSpendTargetMinor),
    feeYearStartDate: a.feeYearStartDate === undefined ? undefined : v1Date(a.feeYearStartDate),
    // iOS carries createdAt; `updatedAt`/`deviceId`/`statementFetchDay` do
    // not exist in the iOS struct and are dropped here.
    createdAt: v1Instant(a.createdAt),
    logoImage: a.logoImage,
    cardArtwork: a.cardArtwork,
    lastFourDigits: a.lastFourDigits,
  };
}

function categoryRow(c: Category): Record<string, unknown> {
  return {
    backupID: c.id,
    name: c.name,
    icon: c.icon,
    isPreset: c.isPreset,
    groupName: c.groupName,
    // `colorIndex` is web-only (iOS gap, `09` §14.1) — omitted.
  };
}

function transactionRow(t: Transaction): Record<string, unknown> {
  return {
    backupID: t.id,
    amount: v1Money(t.amountMinor),
    date: v1Instant(t.occurredAt),
    note: t.note,
    type: enumRaw(TO_V1_TRANSACTION_TYPE, t.type),
    merchantName: t.merchantName,
    accountID: t.accountId,
    toAccountID: t.toAccountId,
    categoryID: t.categoryId,
    paymentMethod:
      t.paymentMethod === undefined ? undefined : enumRaw(TO_V1_PAYMENT_METHOD, t.paymentMethod),
    upiApp: t.upiApp,
    isSplit: t.isSplit,
    myPortionAmount: t.myPortionMinor === undefined ? undefined : v1Money(t.myPortionMinor),
    isLendingRepayment: t.isLendingRepayment,
    isCardPaymentSettlement: t.isCardPaymentSettlement,
    // Web-only: paymentMethodsRaw, additionalPaymentMethods, paidByPersonId,
    // refundedTransactionId are dropped (iOS gap, `09` §14.1).
  };
}

function personRow(p: Person): Record<string, unknown> {
  return { backupID: p.id, name: p.name, createdAt: v1Instant(p.createdAt) };
}

function recurringPaymentRow(r: RecurringPayment): Record<string, unknown> {
  return {
    backupID: r.id,
    name: r.name,
    expectedAmount: v1Money(r.expectedAmountMinor),
    cadence: enumRaw(TO_V1_CADENCE, r.cadence),
    startDate: v1Date(r.startDate),
    categoryID: r.categoryId,
    accountID: r.accountId,
    isSubscription: r.isSubscription,
    isNecessary: r.isNecessary,
    isActive: r.isActive,
    autopayEnabled: r.autopayEnabled,
    isIncome: r.isIncome,
    cancelledDate: r.cancelledDate === undefined ? undefined : v1Date(r.cancelledDate),
    personID: r.personId,
    // isPaused/pausedDate are web-only (iOS gap, `09` §14.1) — omitted.
  };
}

function recurringOccurrenceRow(r: RecurringOccurrence): Record<string, unknown> {
  return {
    backupID: r.id,
    dueDate: v1Date(r.dueDate),
    expectedAmount: v1Money(r.expectedAmountMinor),
    actualAmount: r.actualAmountMinor === undefined ? undefined : v1Money(r.actualAmountMinor),
    isPaid: r.isPaid,
    paidDate: r.paidDate === undefined ? undefined : v1Date(r.paidDate),
    linkedTransactionID: r.linkedTransactionId,
    parentID: r.parentId,
    // isBounced/bouncedDate are web-only (iOS gap, `09` §14.1) — omitted.
  };
}

function investmentRow(i: Investment): Record<string, unknown> {
  return {
    backupID: i.id,
    instrumentType: enumRaw(TO_V1_INSTRUMENT_TYPE, i.instrumentType),
    name: i.name,
    amount: v1Money(i.amountMinor),
    date: v1Date(i.date),
    note: i.note,
    accountID: i.accountId,
    linkedTransactionID: i.linkedTransactionId,
    isRecurring: i.isRecurring,
    isActive: i.isActive,
    cadence: i.cadence === undefined ? undefined : enumRaw(TO_V1_CADENCE, i.cadence),
    autopayEnabled: i.autopayEnabled,
    priorAmount: v1Money(i.priorAmountMinor),
    // iOS *does* carry isPaused/pausedDate for investments (optional).
    isPaused: i.isPaused,
    pausedDate: i.pausedDate === undefined ? undefined : v1Date(i.pausedDate),
    // currentValue/lastValuationDate/upstoxHoldingName are web-only — omitted.
  };
}

function investmentOccurrenceRow(i: InvestmentOccurrence): Record<string, unknown> {
  return {
    backupID: i.id,
    dueDate: v1Date(i.dueDate),
    expectedAmount: v1Money(i.expectedAmountMinor),
    actualAmount: i.actualAmountMinor === undefined ? undefined : v1Money(i.actualAmountMinor),
    isContributed: i.isContributed,
    contributedDate: i.contributedDate === undefined ? undefined : v1Date(i.contributedDate),
    linkedTransactionID: i.linkedTransactionId,
    parentID: i.parentId,
    isBounced: i.isBounced,
    bouncedDate: i.bouncedDate === undefined ? undefined : v1Date(i.bouncedDate),
    isPaused: i.isPaused,
    pausedDate: i.pausedDate === undefined ? undefined : v1Date(i.pausedDate),
  };
}

function lendingEntryRow(l: LendingEntry): Record<string, unknown> {
  return {
    backupID: l.id,
    amount: v1Money(l.amountMinor),
    date: v1Instant(l.occurredAt),
    note: l.note,
    kind: enumRaw(TO_V1_LENDING_KIND, l.kind),
    personID: l.personId,
    linkedTransactionID: l.linkedTransactionId,
    sourceTransactionID: l.sourceTransactionId,
  };
}

function splitAllocationRow(s: SplitAllocation): Record<string, unknown> {
  return {
    backupID: s.id,
    amount: v1Money(s.amountMinor),
    personID: s.personId,
    transactionID: s.transactionId,
    lendingEntryID: s.lendingEntryId,
  };
}

function creditCardEmiRow(e: CreditCardEMI): Record<string, unknown> {
  return {
    backupID: e.id,
    name: e.name,
    accountID: e.accountId,
    principalAmount: v1Money(e.principalAmountMinor),
    monthlyAmount: v1Money(e.monthlyAmountMinor),
    tenureMonths: e.tenureMonths,
    startDate: v1Date(e.startDate),
    isActive: e.isActive,
  };
}

function emiInstallmentRow(e: EMIInstallment): Record<string, unknown> {
  return {
    backupID: e.id,
    installmentNumber: e.installmentNumber,
    dueDate: v1Date(e.dueDate),
    amount: v1Money(e.amountMinor),
    isPaid: e.isPaid,
    paidDate: e.paidDate === undefined ? undefined : v1Date(e.paidDate),
    linkedTransactionID: e.linkedTransactionId,
    parentID: e.parentId,
  };
}

function cardPaymentRow(c: CardPayment): Record<string, unknown> {
  return {
    backupID: c.id,
    type: enumRaw(TO_V1_CARD_PAYMENT_TYPE, c.type),
    amount: v1Money(c.amountMinor),
    feeAmount: c.feeAmountMinor === undefined ? undefined : v1Money(c.feeAmountMinor),
    extraUnloggedAmount: v1Money(c.extraUnloggedAmountMinor),
    extraAmountCategoryID: c.extraAmountCategoryId,
    date: v1Date(c.date),
    note: c.note,
    cardID: c.cardId,
    sourceAccountID: c.sourceAccountId,
    cardTransactionID: c.cardTransactionId,
    sourceTransactionID: c.sourceTransactionId,
    feeTransactionID: c.feeTransactionId,
  };
}

function loanRow(l: Loan): Record<string, unknown> {
  return {
    backupID: l.id,
    name: l.name,
    principalAmount: v1Money(l.principalAmountMinor),
    // A percentage, not money — exported unconverted.
    interestRate: l.interestRate,
    emiAmount: v1Money(l.emiAmountMinor),
    tenureMonths: l.tenureMonths,
    startDate: v1Date(l.startDate),
    accountID: l.accountId,
    isActive: l.isActive,
  };
}

function loanInstallmentRow(l: LoanInstallment): Record<string, unknown> {
  return {
    backupID: l.id,
    installmentNumber: l.installmentNumber,
    dueDate: v1Date(l.dueDate),
    amount: v1Money(l.amountMinor),
    isPaid: l.isPaid,
    paidDate: l.paidDate === undefined ? undefined : v1Date(l.paidDate),
    linkedTransactionID: l.linkedTransactionId,
    parentID: l.parentId,
  };
}

/** `SettingsBackup`: only the four UserDefaults-backed lists, as raw strings. */
function settingsRow(s: Settings): Record<string, unknown> {
  return {
    gmailSenderTerms: s.gmailSenderTerms,
    statementSenderTerms: s.gmailStatementSenderTerms,
    dematSenderTerms: s.gmailDematSenderTerms,
    upiLogos: s.upiLogos,
    knownUPIApps: s.knownUPIApps,
  };
}
