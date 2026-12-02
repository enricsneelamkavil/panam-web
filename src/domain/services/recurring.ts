/**
 * Recurring payments — `05` §7, `09` §8.
 *
 * Ported from `RecurringOccurrenceGenerator` and `RecurringOccurrence.markPaid`.
 * The D-09 correction makes an `isIncome` template create an `.income`
 * transaction (crediting the account) instead of an expense.
 */

import { err, ok, validationError, type Result } from "@/lib/result";

import { addDays, addMonths, startOfLocalDayInstant, type LocalDate } from "../dates";
import type {
  Draft,
  Instant,
  MoneyEvent,
  RecurringOccurrence,
  RecurringPayment,
  Transaction,
  UUID,
} from "../models/entities";
import { isReminderEligible } from "../models/enums";
import { projectRecurringOccurrence } from "../events/projector";
import { occurrenceDates } from "./schedule";

export type RecurringGenerationInput = {
  readonly payment: RecurringPayment;
  readonly today: LocalDate;
  readonly existingDueDates?: readonly LocalDate[];
  readonly monthsAhead?: number;
};

/** Missing occurrences from the start date through the 12-month horizon. */
export function generateRecurringOccurrences(
  input: RecurringGenerationInput,
): Draft<RecurringOccurrence>[] {
  const { payment, today, existingDueDates = [], monthsAhead = 12 } = input;
  if (!payment.isActive || payment.isPaused) return [];

  const horizon = addMonths(today, monthsAhead);
  return occurrenceDates(payment.startDate, payment.cadence, horizon, existingDueDates).map(
    (dueDate) => ({
      parentId: payment.id,
      dueDate,
      expectedAmountMinor: payment.expectedAmountMinor,
      isPaid: false,
      isBounced: false,
    }),
  );
}

export type MarkPaidInput = {
  readonly payment: RecurringPayment;
  readonly occurrence: RecurringOccurrence;
  readonly actualAmountMinor: number;
  readonly today: LocalDate;
  readonly occurredAt: Instant;
  readonly paidOn?: LocalDate;
  readonly categoryName?: string;
};

export type MarkPaidPlan = {
  readonly occurrence: RecurringOccurrence;
  readonly transaction: Draft<Transaction>;
  readonly event: Draft<MoneyEvent>;
};

/**
 * Marks an occurrence paid and builds the linked transaction.
 *
 * Date rule (verified): explicit `paidOn`, else the due date for daily
 * templates, else today. Income templates use `.income`; everything else uses
 * `.expense`, matching the approved D-09 correction.
 */
export function markOccurrencePaid(input: MarkPaidInput): Result<MarkPaidPlan> {
  if (!Number.isSafeInteger(input.actualAmountMinor) || input.actualAmountMinor <= 0) {
    return err(validationError("recurring.amount", "Enter an amount greater than zero."));
  }

  const localDate =
    input.paidOn ?? (input.payment.cadence === "daily" ? input.occurrence.dueDate : input.today);
  const occurredAt =
    localDate === input.today ? input.occurredAt : startOfLocalDayInstant(localDate);
  const type = input.payment.isIncome ? "income" : "expense";

  const occurrence: RecurringOccurrence = {
    ...input.occurrence,
    isPaid: true,
    paidDate: localDate,
    actualAmountMinor: input.actualAmountMinor,
  };

  const transaction: Draft<Transaction> = {
    amountMinor: input.actualAmountMinor,
    occurredAt,
    localDate,
    note: input.payment.name,
    type,
    ...(input.payment.accountId ? { accountId: input.payment.accountId } : {}),
    ...(input.payment.categoryId ? { categoryId: input.payment.categoryId } : {}),
    isSplit: false,
    isLendingRepayment: false,
    isCardPaymentSettlement: false,
  };

  return ok({
    occurrence,
    transaction,
    event: projectRecurringOccurrence(input.payment, occurrence, input.categoryName),
  });
}

export type RegenerationPlan = {
  readonly removeIds: readonly UUID[];
  readonly add: readonly Draft<RecurringOccurrence>[];
};

/** Deletes only unpaid future occurrences, then regenerates (iOS edit path). */
export function regenerateFutureUnpaid(
  payment: RecurringPayment,
  occurrences: readonly RecurringOccurrence[],
  today: LocalDate,
): RegenerationPlan {
  const removeIds = occurrences
    .filter((occurrence) => !occurrence.isPaid && occurrence.dueDate > today)
    .map((occurrence) => occurrence.id);
  const removed = new Set(removeIds);
  const remainingDueDates = occurrences
    .filter((occurrence) => !removed.has(occurrence.id))
    .map((occurrence) => occurrence.dueDate);
  return {
    removeIds,
    add: generateRecurringOccurrences({ payment, today, existingDueDates: remainingDueDates }),
  };
}

export type LifecyclePlan = {
  readonly payment: RecurringPayment;
  readonly removeIds: readonly UUID[];
  readonly add: readonly Draft<RecurringOccurrence>[];
};

function futureUnpaidIds(occurrences: readonly RecurringOccurrence[], today: LocalDate): UUID[] {
  return occurrences
    .filter((occurrence) => !occurrence.isPaid && occurrence.dueDate > today)
    .map((occurrence) => occurrence.id);
}

/** Pause keeps history and removes future unpaid occurrences. */
export function pauseRecurringPayment(
  payment: RecurringPayment,
  occurrences: readonly RecurringOccurrence[],
  today: LocalDate,
): LifecyclePlan {
  return {
    payment: { ...payment, isPaused: true, pausedDate: today },
    removeIds: futureUnpaidIds(occurrences, today),
    add: [],
  };
}

/** Cancel is final: inactive + cancelled date, future unpaid removed. */
export function cancelRecurringPayment(
  payment: RecurringPayment,
  occurrences: readonly RecurringOccurrence[],
  today: LocalDate,
): LifecyclePlan {
  const { pausedDate, ...rest } = payment;
  void pausedDate;
  return {
    payment: {
      ...rest,
      isActive: false,
      isPaused: false,
      cancelledDate: today,
    },
    removeIds: futureUnpaidIds(occurrences, today),
    add: [],
  };
}

/** Restart clears a pause and regenerates upcoming occurrences. */
export function restartRecurringPayment(
  payment: RecurringPayment,
  occurrences: readonly RecurringOccurrence[],
  today: LocalDate,
): LifecyclePlan {
  const { pausedDate, ...rest } = payment;
  void pausedDate;
  const restored: RecurringPayment = { ...rest, isPaused: false };
  return {
    payment: restored,
    removeIds: [],
    add: generateRecurringOccurrences({
      payment: restored,
      today,
      existingDueDates: occurrences.map((occurrence) => occurrence.dueDate),
    }),
  };
}

/** Reactivate clears a cancellation and regenerates upcoming occurrences. */
export function reactivateRecurringPayment(
  payment: RecurringPayment,
  occurrences: readonly RecurringOccurrence[],
  today: LocalDate,
): LifecyclePlan {
  const { cancelledDate, pausedDate, ...rest } = payment;
  void cancelledDate;
  void pausedDate;
  const restored: RecurringPayment = { ...rest, isActive: true, isPaused: false };
  return {
    payment: restored,
    removeIds: [],
    add: generateRecurringOccurrences({
      payment: restored,
      today,
      existingDueDates: occurrences.map((occurrence) => occurrence.dueDate),
    }),
  };
}

/**
 * Dashboard "overdue or due soon" predicate (`isOverdueOrDueSoon`): unpaid,
 * active, not paused, reminder-eligible, due within the next seven days with
 * no lower bound. Bounced occurrences are deliberately not filtered here,
 * matching the verified Swift predicate.
 */
export function isOverdueOrDueSoon(
  occurrence: RecurringOccurrence,
  payment: RecurringPayment | undefined,
  today: LocalDate,
  windowDays = 7,
): boolean {
  if (!payment || occurrence.isPaid) return false;
  if (!payment.isActive || payment.isPaused) return false;
  if (!isReminderEligible(payment.cadence)) return false;
  return occurrence.dueDate <= addDays(today, windowDays);
}
