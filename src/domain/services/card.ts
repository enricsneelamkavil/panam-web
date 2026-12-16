/**
 * Credit-card mechanics — `05` §6, `09` §8.
 *
 * Statement windows, utilization, fee-year spend and card-payment legs.
 * Card payments settle debt already counted as spend, so their source
 * transaction is flagged `isCardPaymentSettlement`; a fee/extra leg is a real
 * new cost and stays unflagged.
 */

import { err, ok, validationError, type Result } from "@/lib/result";

import {
  addMonths,
  addYears,
  daysInMonth,
  diffDays,
  makeLocalDate,
  parseLocalDate,
  startOfLocalDayInstant,
  startOfMonth,
  type LocalDate,
} from "../dates";
import { assertPaise, sumPaise, type Paise } from "../money";
import type {
  Account,
  CardPayment,
  CardPaymentType,
  CreditLimitGroup,
  Draft,
  Instant,
  Transaction,
  UUID,
} from "../models/entities";
import { effectiveAmount, isExpenseLike } from "../models/enums";

export type ClosedRange = { readonly start: LocalDate; readonly end: LocalDate };

function clampedMonthDay(date: LocalDate, day: number): LocalDate {
  const { year, month } = parseLocalDate(date);
  return makeLocalDate(year, month, Math.min(Math.max(day, 1), daysInMonth(year, month)));
}

/** Next occurrence of `day` on or after `today` (today counts). */
export function nextMonthlyDay(today: LocalDate, day: number): LocalDate {
  const thisMonth = clampedMonthDay(today, day);
  if (thisMonth >= today) return thisMonth;
  return clampedMonthDay(addMonths(startOfMonth(today), 1), day);
}

/** The most recently closed statement window, inclusive at both ends. */
export function statementPeriod(card: Account, today: LocalDate): ClosedRange | null {
  if (card.statementDay === undefined) return null;
  const next = nextMonthlyDay(today, card.statementDay);
  const previous = clampedMonthDay(addMonths(next, -1), card.statementDay);
  return { start: previous, end: next };
}

/** Due date paired with a statement date (`dueDay < statementDay` → next month). */
export function statementDueDate(card: Account, statementDate: LocalDate): LocalDate | null {
  if (card.statementDay === undefined || card.dueDay === undefined) return null;
  const base =
    card.dueDay < card.statementDay
      ? addMonths(startOfMonth(statementDate), 1)
      : startOfMonth(statementDate);
  return clampedMonthDay(base, card.dueDay);
}

/** Bill currently owed: due date paired with the prior statement date. */
export function outstandingDueDate(card: Account, today: LocalDate): LocalDate | null {
  if (card.statementDay === undefined) return null;
  const next = nextMonthlyDay(today, card.statementDay);
  const previous = clampedMonthDay(addMonths(next, -1), card.statementDay);
  return statementDueDate(card, previous);
}

export function isOutstandingOverdue(card: Account, today: LocalDate): boolean {
  const due = outstandingDueDate(card, today);
  return due !== null && due < today;
}

/** Utilization ratio, or null when no usable limit is configured. */
export function cardUtilization(card: Account): number | null {
  if (card.creditLimitMinor === undefined || card.creditLimitMinor <= 0) return null;
  if (!Number.isSafeInteger(card.creditLimitMinor) || !Number.isFinite(card.balanceMinor)) {
    return null;
  }
  return Math.max(card.balanceMinor / card.creditLimitMinor, 0);
}

export type CreditCardLimitSummary = {
  /** Sum of known, valid limits; incomplete totals are explicitly flagged. */
  readonly totalCreditLimitMinor: Paise;
  readonly totalCreditLimitComplete: boolean;
  readonly totalCreditLimitKnown: boolean;
  readonly aggregateUtilisedCreditMinor: Paise;
  readonly aggregateApplicableCreditLimitMinor: Paise;
  readonly aggregateApplicableUtilisedCreditMinor: Paise;
  readonly excludedUtilisedCreditMinor: Paise;
  /** Aggregate utilised credit ÷ aggregate applicable limit; never NaN or Infinity. */
  readonly overallUtilization: number | null;
  readonly overallUtilizationReliable: boolean;
  readonly incompleteLimitData: boolean;
  readonly missingLimitCount: number;
  readonly invalidLimitCount: number;
  readonly zeroLimitCount: number;
};

export function validCreditLimit(value: number | undefined): value is number {
  return value !== undefined && Number.isSafeInteger(value) && value >= 0;
}

function positiveBalanceMinor(value: number): number {
  return Number.isFinite(value) ? Math.max(value, 0) : 0;
}

/**
 * Portfolio-wide credit-limit and utilisation summary for credit cards only.
 * Positive card balances are amounts owed. Overpayments clamp to zero per card;
 * over-limit balances remain above 100%. Known zero limits are not missing.
 * Shared-limit relationships are not present in the account model.
 */
export function creditCardLimitSummary(cards: readonly Account[]): CreditCardLimitSummary {
  const creditCards = cards.filter((card) => card.type === "creditCard");
  let totalCreditLimitMinor = 0;
  let aggregateUtilisedCreditMinor = 0;
  let aggregateApplicableCreditLimitMinor = 0;
  let aggregateApplicableUtilisedCreditMinor = 0;
  let excludedUtilisedCreditMinor = 0;
  let missingLimitCount = 0;
  let invalidLimitCount = 0;
  let zeroLimitCount = 0;

  for (const card of creditCards) {
    const limit = card.creditLimitMinor;
    const balanceOwedMinor = positiveBalanceMinor(card.balanceMinor);
    aggregateUtilisedCreditMinor = sumPaise([aggregateUtilisedCreditMinor, balanceOwedMinor]);

    if (limit === undefined) {
      missingLimitCount += 1;
      excludedUtilisedCreditMinor = sumPaise([excludedUtilisedCreditMinor, balanceOwedMinor]);
      continue;
    }
    if (!validCreditLimit(limit)) {
      invalidLimitCount += 1;
      excludedUtilisedCreditMinor = sumPaise([excludedUtilisedCreditMinor, balanceOwedMinor]);
      continue;
    }

    totalCreditLimitMinor = sumPaise([totalCreditLimitMinor, limit]);
    if (limit === 0) {
      zeroLimitCount += 1;
      if (balanceOwedMinor > 0) excludedUtilisedCreditMinor = sumPaise([excludedUtilisedCreditMinor, balanceOwedMinor]);
      continue;
    }

    aggregateApplicableCreditLimitMinor = sumPaise([aggregateApplicableCreditLimitMinor, limit]);
    aggregateApplicableUtilisedCreditMinor = sumPaise([aggregateApplicableUtilisedCreditMinor, balanceOwedMinor]);
  }

  const canCalculate = aggregateApplicableCreditLimitMinor > 0;
  const overallUtilization = canCalculate
    ? aggregateApplicableUtilisedCreditMinor / aggregateApplicableCreditLimitMinor
    : null;
  const incompleteLimitData =
    missingLimitCount > 0 || invalidLimitCount > 0 || excludedUtilisedCreditMinor > 0;

  return {
    totalCreditLimitMinor,
    totalCreditLimitComplete: missingLimitCount === 0 && invalidLimitCount === 0,
    totalCreditLimitKnown:
      totalCreditLimitMinor > 0 ||
      creditCards.some((card) => validCreditLimit(card.creditLimitMinor)),
    aggregateUtilisedCreditMinor,
    aggregateApplicableCreditLimitMinor,
    aggregateApplicableUtilisedCreditMinor,
    excludedUtilisedCreditMinor,
    overallUtilization,
    overallUtilizationReliable: overallUtilization !== null,
    incompleteLimitData,
    missingLimitCount,
    invalidLimitCount,
    zeroLimitCount,
  };
}

/**
 * Shared credit-limit domain (CC1).
 *
 * A `CreditLimitGroup` is the single authoritative credit facility for a set of
 * member cards. Membership is expressed by `Account.creditLimitGroupId` — the
 * single source of truth; there is no separate membership table (CC-P01, CC-P14).
 * Each group carries exactly one authoritative limit; member cards do not
 * contribute duplicate limits to portfolio aggregation (CC-P03, CC-P05).
 *
 * Utilized credit for a shared group is the sum of each member's nonnegative
 * outstanding balance. One member's overpayment never offsets another's debt
 * (CC-P07). Balances themselves are never mutated — grouping affects
 * credit-capacity calculations only (CC-P10).
 */

/** Resolves the group a card belongs to, or `null` when independent or dangling. */
export function creditLimitGroup(
  card: Account,
  groups: readonly CreditLimitGroup[],
): CreditLimitGroup | null {
  if (card.creditLimitGroupId === undefined) return null;
  return groups.find((group) => group.id === card.creditLimitGroupId) ?? null;
}

/** True when a card references a group id that does not exist. */
export function isDanglingGroupReference(
  card: Account,
  groups: readonly CreditLimitGroup[],
): boolean {
  return card.creditLimitGroupId !== undefined && creditLimitGroup(card, groups) === null;
}

/** The credit-card members of a group. Non-credit-card accounts are never members. */
export function creditLimitGroupMembers(
  group: CreditLimitGroup,
  cards: readonly Account[],
): readonly Account[] {
  return cards.filter(
    (card) => card.type === "creditCard" && card.creditLimitGroupId === group.id,
  );
}

/** Validates that only credit cards may carry a group reference. */
export function validateCreditLimitGroupCard(card: Account): Result<void> {
  if (card.creditLimitGroupId !== undefined && card.type !== "creditCard") {
    return err(
      validationError(
        "creditLimitGroup.notCreditCard",
        "Only credit cards can belong to a shared credit-limit group.",
        "creditLimitGroupId",
      ),
    );
  }
  return ok(undefined);
}

/** Sum of each member's nonnegative outstanding balance. Overpayments clamp to
 * zero and never offset another member's debt. */
export function groupUtilizedMinor(
  group: CreditLimitGroup,
  members: readonly Account[],
): Paise {
  return sumPaise(members.map((member) => Math.max(member.balanceMinor, 0)));
}

/** Estimated available credit: `max(0, limit - utilized)`. */
export function availableCreditMinor(limit: Paise, utilized: Paise): Paise {
  return Math.max(limit - utilized, 0);
}

/** Over-limit amount: `max(0, utilized - limit)`. */
export function overLimitAmount(limit: Paise, utilized: Paise): Paise {
  return Math.max(utilized - limit, 0);
}

/** Utilization ratio `utilized / limit`, or `null` when no usable limit. */
export function facilityUtilization(utilized: Paise, limit: Paise): number | null {
  if (!validCreditLimit(limit) || limit <= 0) return null;
  if (!Number.isSafeInteger(utilized) || !Number.isFinite(utilized)) return null;
  return utilized / limit;
}

/** Portfolio-wide credit-limit summary covering independent cards and shared groups. */
export interface SharedCreditLimitSummary {
  /** Sum of known, valid limits; each facility counted exactly once. */
  readonly totalCreditLimitMinor: Paise;
  readonly totalCreditLimitComplete: boolean;
  readonly totalCreditLimitKnown: boolean;
  /** Sum of every member's nonnegative balance across all facilities. */
  readonly aggregateUtilisedCreditMinor: Paise;
  readonly aggregateApplicableCreditLimitMinor: Paise;
  readonly aggregateApplicableUtilisedCreditMinor: Paise;
  /** Utilised credit from facilities without a usable limit (excluded from ratios). */
  readonly excludedUtilisedCreditMinor: Paise;
  /** Aggregate utilised ÷ aggregate applicable limit; never NaN or Infinity. */
  readonly overallUtilization: number | null;
  readonly overallUtilizationReliable: boolean;
  readonly incompleteLimitData: boolean;
  readonly missingLimitCount: number;
  readonly invalidLimitCount: number;
  readonly zeroLimitCount: number;
  readonly facilityCount: number;
  readonly sharedGroupCount: number;
}

/**
 * Group-aware portfolio summary. Each shared group is one facility (its limit
 * counted once); independent cards are their own facilities. Unknown or invalid
 * limits keep their debt in `aggregateUtilisedCreditMinor` but exclude it from
 * known-facility utilization (CC-P09). Balances are never mutated (CC-P10).
 */
export function sharedCreditCardLimitSummary(
  cards: readonly Account[],
  groups: readonly CreditLimitGroup[],
): SharedCreditLimitSummary {
  const creditCards = cards.filter((card) => card.type === "creditCard");
  const processedGroupIds = new Set<UUID>();
  let totalCreditLimitMinor = 0;
  let aggregateUtilisedCreditMinor = 0;
  let aggregateApplicableCreditLimitMinor = 0;
  let aggregateApplicableUtilisedCreditMinor = 0;
  let excludedUtilisedCreditMinor = 0;
  let missingLimitCount = 0;
  let invalidLimitCount = 0;
  let zeroLimitCount = 0;
  let sharedGroupCount = 0;
  let independentCount = 0;

  function processFacility(limit: Paise | undefined, utilized: Paise): void {
    aggregateUtilisedCreditMinor = sumPaise([aggregateUtilisedCreditMinor, utilized]);
    if (limit === undefined) {
      missingLimitCount += 1;
      excludedUtilisedCreditMinor = sumPaise([excludedUtilisedCreditMinor, utilized]);
      return;
    }
    if (!validCreditLimit(limit)) {
      invalidLimitCount += 1;
      excludedUtilisedCreditMinor = sumPaise([excludedUtilisedCreditMinor, utilized]);
      return;
    }
    totalCreditLimitMinor = sumPaise([totalCreditLimitMinor, limit]);
    if (limit === 0) {
      zeroLimitCount += 1;
      if (utilized > 0) excludedUtilisedCreditMinor = sumPaise([excludedUtilisedCreditMinor, utilized]);
      return;
    }
    aggregateApplicableCreditLimitMinor = sumPaise([aggregateApplicableCreditLimitMinor, limit]);
    aggregateApplicableUtilisedCreditMinor = sumPaise([aggregateApplicableUtilisedCreditMinor, utilized]);
  }

  // Shared groups: each group referenced by at least one credit card is one facility.
  for (const card of creditCards) {
    const group = creditLimitGroup(card, groups);
    if (group === null || processedGroupIds.has(group.id)) continue;
    processedGroupIds.add(group.id);
    sharedGroupCount += 1;
    const members = creditLimitGroupMembers(group, creditCards);
    processFacility(group.creditLimitMinor, groupUtilizedMinor(group, members));
  }

  // Independent cards: no usable group reference (dangling references fall here as unknown).
  for (const card of creditCards) {
    if (creditLimitGroup(card, groups) !== null) continue;
    independentCount += 1;
    processFacility(card.creditLimitMinor, Math.max(card.balanceMinor, 0));
  }

  const facilityCount = sharedGroupCount + independentCount;
  const canCalculate = aggregateApplicableCreditLimitMinor > 0;
  const overallUtilization = canCalculate
    ? aggregateApplicableUtilisedCreditMinor / aggregateApplicableCreditLimitMinor
    : null;
  const incompleteLimitData =
    missingLimitCount > 0 || invalidLimitCount > 0 || excludedUtilisedCreditMinor > 0;

  return {
    totalCreditLimitMinor,
    totalCreditLimitComplete: missingLimitCount === 0 && invalidLimitCount === 0,
    totalCreditLimitKnown:
      totalCreditLimitMinor > 0 ||
      creditCards.some((card) => validCreditLimit(card.creditLimitMinor)) ||
      groups.some((group) => validCreditLimit(group.creditLimitMinor)),
    aggregateUtilisedCreditMinor,
    aggregateApplicableCreditLimitMinor,
    aggregateApplicableUtilisedCreditMinor,
    excludedUtilisedCreditMinor,
    overallUtilization,
    overallUtilizationReliable: overallUtilization !== null,
    incompleteLimitData,
    missingLimitCount,
    invalidLimitCount,
    zeroLimitCount,
    facilityCount,
    sharedGroupCount,
  };
}

export type UtilizationBand = "green" | "yellow" | "red";

export function utilizationBand(utilization: number): UtilizationBand {
  if (utilization < 0.3) return "green";
  if (utilization < 0.7) return "yellow";
  return "red";
}

/** Current fee-year window: `feeYearStartDate` rolled forward until it contains today. */
export function feeYearWindow(card: Account, today: LocalDate): ClosedRange | null {
  if (!card.feeYearStartDate) return null;
  let start = card.feeYearStartDate;
  for (let guard = 0; guard < 200; guard += 1) {
    const end = addYears(start, 1);
    if (today < end) return { start, end };
    start = end;
  }
  return null;
}

/** Purchase-only spend in the fee year, excluding card-payment legs. */
export function feeYearSpendMinor(
  card: Account,
  transactions: readonly Transaction[],
  cardPayments: readonly CardPayment[],
  today: LocalDate,
): Paise {
  const window = feeYearWindow(card, today);
  if (!window) return 0;
  const legIds = new Set<UUID>();
  for (const payment of cardPayments) {
    if (payment.cardId !== card.id && payment.sourceAccountId !== card.id) continue;
    if (payment.cardTransactionId) legIds.add(payment.cardTransactionId);
    if (payment.sourceTransactionId) legIds.add(payment.sourceTransactionId);
    if (payment.feeTransactionId) legIds.add(payment.feeTransactionId);
  }

  return transactions
    .filter((transaction) => transaction.accountId === card.id)
    .filter((transaction) => !legIds.has(transaction.id))
    .filter((transaction) => isExpenseLike(transaction.type))
    .filter(
      (transaction) => transaction.localDate >= window.start && transaction.localDate < window.end,
    )
    .reduce((total, transaction) => total + effectiveAmount(transaction), 0);
}

export type FeeWaiver = {
  readonly spendMinor: Paise;
  readonly targetMinor: Paise;
  readonly progress: number;
  readonly remainingMinor: Paise;
  readonly daysLeft: number;
};

export function feeWaiverStatus(
  card: Account,
  transactions: readonly Transaction[],
  cardPayments: readonly CardPayment[],
  today: LocalDate,
): FeeWaiver | null {
  if (card.feeWaiverSpendTargetMinor === undefined) return null;
  const targetMinor = card.feeWaiverSpendTargetMinor;
  const spendMinor = feeYearSpendMinor(card, transactions, cardPayments, today);
  const window = feeYearWindow(card, today);
  const daysLeft = window ? diffDays(today, window.end) : 0;
  return {
    spendMinor,
    targetMinor,
    progress: targetMinor > 0 ? Math.min(spendMinor / targetMinor, 1) : 0,
    remainingMinor: Math.max(targetMinor - spendMinor, 0),
    daysLeft,
  };
}

export type CardPaymentInput = {
  readonly type: CardPaymentType;
  readonly amountMinor: Paise;
  readonly feeAmountMinor?: Paise;
  readonly extraUnloggedAmountMinor?: Paise;
  readonly extraAmountCategoryId?: UUID;
  /** Optional category for settlement legs; the caller resolves "Credit Card Bill". */
  readonly sourceCategoryId?: UUID;
  readonly date: LocalDate;
  /** Defaults to the start of the local payment day. */
  readonly occurredAt?: Instant;
  readonly note: string;
  readonly cardId: UUID;
  readonly cardName?: string;
  readonly sourceAccountId?: UUID;
};

export type CardPaymentPlan = {
  readonly settlementAmountMinor: Paise;
  readonly cardDeltaMinor: Paise;
  readonly sourceTransaction: Draft<Transaction> | null;
  readonly feeTransaction: Draft<Transaction> | null;
};

/**
 * Mirrors `CardPayment.record`: settle only `amount − extra` for a bill
 * payment, book the fee/extra as its own unflagged expense, then reduce card
 * debt by the full `amount`.
 */
export function planCardPayment(input: CardPaymentInput): Result<CardPaymentPlan> {
  assertPaise(input.amountMinor);
  if (input.amountMinor <= 0) {
    return err(validationError("cardPayment.amount", "Enter an amount greater than zero."));
  }
  const feeAmount = input.feeAmountMinor ?? 0;
  const extra = input.type === "billPayment" ? (input.extraUnloggedAmountMinor ?? 0) : 0;
  if (feeAmount < 0 || extra < 0) {
    return err(validationError("cardPayment.negative", "Amounts cannot be negative."));
  }
  if (input.type === "billPayment" && extra > input.amountMinor) {
    return err(validationError("cardPayment.extra", "The extra amount cannot exceed the payment."));
  }

  const settlementAmountMinor =
    input.type === "billPayment" ? input.amountMinor - extra : input.amountMinor;
  const cardLabel = input.cardName ?? "card";
  const occurredAt = input.occurredAt ?? startOfLocalDayInstant(input.date);

  const sourceTransaction: Draft<Transaction> | null = input.sourceAccountId
    ? {
        amountMinor: settlementAmountMinor,
        occurredAt,
        localDate: input.date,
        note:
          input.type === "billPayment"
            ? `Payment to ${cardLabel}`
            : `Advance payment to ${cardLabel}`,
        type: "expense",
        accountId: input.sourceAccountId,
        ...(input.sourceCategoryId ? { categoryId: input.sourceCategoryId } : {}),
        isSplit: false,
        isLendingRepayment: false,
        isCardPaymentSettlement: true,
      }
    : null;

  let feeTransaction: Draft<Transaction> | null = null;
  if (input.sourceAccountId) {
    if (input.type === "cashAdvance" && feeAmount > 0) {
      feeTransaction = {
        amountMinor: feeAmount,
        occurredAt,
        localDate: input.date,
        note: "Advance payment fee",
        type: "expense",
        accountId: input.sourceAccountId,
        ...(input.sourceCategoryId ? { categoryId: input.sourceCategoryId } : {}),
        isSplit: false,
        isLendingRepayment: false,
        isCardPaymentSettlement: false,
      };
    } else if (input.type === "billPayment" && extra > 0) {
      feeTransaction = {
        amountMinor: extra,
        occurredAt,
        localDate: input.date,
        note: "Extra amount not already logged",
        type: "expense",
        accountId: input.sourceAccountId,
        ...(input.extraAmountCategoryId ? { categoryId: input.extraAmountCategoryId } : {}),
        isSplit: false,
        isLendingRepayment: false,
        isCardPaymentSettlement: false,
      };
    }
  }

  return ok({
    settlementAmountMinor,
    cardDeltaMinor: -input.amountMinor,
    sourceTransaction,
    feeTransaction,
  });
}

export type CardPaymentReversal = {
  readonly sourceTransactionId: UUID | null;
  readonly feeTransactionId: UUID | null;
  readonly cardDeltaMinor: Paise;
};

/** Restores card debt and reports the legs the caller should reverse/delete. */
export function planCardPaymentReversal(payment: CardPayment): CardPaymentReversal {
  return {
    sourceTransactionId: payment.sourceTransactionId ?? null,
    feeTransactionId: payment.feeTransactionId ?? null,
    cardDeltaMinor: payment.amountMinor,
  };
}
