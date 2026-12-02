/**
 * Lending ledger — `05` §5, `09` §8.
 *
 * Positive net balance means the person owes you. Settlements are flagged
 * `isLendingRepayment` so they never enter income or expense totals.
 *
 * The iOS Settle Up screen only proved `amount > 0`; the overpayment guard is
 * explicitly unknown in `05` §21. This port therefore allows partial and full
 * settlement without inventing a cap, and flags the open question in `11`.
 */

import { err, ok, validationError, type Result } from "@/lib/result";

import { assertPaise, type Paise } from "../money";
import type {
  Draft,
  Instant,
  LendingEntry,
  LendingKind,
  LocalDate,
  Transaction,
  UUID,
} from "../models/entities";
import { ledgerSign, lendingTransactionType } from "../models/enums";

/** Σ(sign × amount); positive = they owe you. */
export function personNetBalanceMinor(entries: readonly LendingEntry[]): Paise {
  let total = 0;
  for (const entry of entries) {
    assertPaise(entry.amountMinor);
    total += ledgerSign(entry.kind) * entry.amountMinor;
  }
  return total;
}

export function outstandingMinor(entries: readonly LendingEntry[]): Paise {
  return Math.abs(personNetBalanceMinor(entries));
}

export type LendingEntryPlan = {
  readonly entry: Draft<LendingEntry>;
  /** Omitted for split-derived entries, which reuse the parent transaction. */
  readonly transaction: Draft<Transaction> | null;
};

export type CreateLendingEntryInput = {
  readonly kind: LendingKind;
  readonly amountMinor: Paise;
  readonly personId: UUID;
  readonly occurredAt: Instant;
  readonly localDate: LocalDate;
  readonly note: string;
  readonly accountId?: UUID;
  readonly isSplitDerived?: boolean;
  readonly sourceTransactionId?: UUID;
};

/**
 * Direct lending entry plus the account movement it creates. Split-derived
 * entries carry `sourceTransactionId` and no transaction of their own.
 */
export function createLendingEntry(input: CreateLendingEntryInput): Result<LendingEntryPlan> {
  assertPaise(input.amountMinor);
  if (input.amountMinor <= 0) {
    return err(validationError("lending.amount", "Enter an amount greater than zero."));
  }
  if (input.isSplitDerived && !input.sourceTransactionId) {
    return err(validationError("lending.source", "A split entry needs its parent transaction."));
  }

  const entry: Draft<LendingEntry> = {
    amountMinor: input.amountMinor,
    occurredAt: input.occurredAt,
    localDate: input.localDate,
    note: input.note,
    kind: input.kind,
    personId: input.personId,
    ...(input.isSplitDerived && input.sourceTransactionId
      ? { sourceTransactionId: input.sourceTransactionId }
      : {}),
  };

  if (input.isSplitDerived || !input.accountId) {
    return ok({ entry, transaction: null });
  }

  const transactionType = lendingTransactionType(input.kind);
  return ok({
    entry,
    transaction: {
      amountMinor: input.amountMinor,
      occurredAt: input.occurredAt,
      localDate: input.localDate,
      note: input.note,
      type: transactionType,
      accountId: input.accountId,
      isSplit: false,
      isLendingRepayment: false,
      isCardPaymentSettlement: false,
    },
  });
}

export type SettleUpInput = {
  readonly personId: UUID;
  readonly netBalanceMinor: Paise;
  readonly amountMinor: Paise;
  readonly occurredAt: Instant;
  readonly localDate: LocalDate;
  readonly note: string;
  readonly accountId: UUID;
};

export type SettleUpPlan = {
  readonly kind: LendingKind;
  readonly amountMinor: Paise;
  readonly entry: Draft<LendingEntry>;
  readonly transaction: Draft<Transaction>;
};

/**
 * A settlement cancels the outstanding balance: `repaymentReceived` when they
 * owe you, `repaymentMade` when you owe them.
 */
export function settleUp(input: SettleUpInput): Result<SettleUpPlan> {
  assertPaise(input.amountMinor);
  assertPaise(input.netBalanceMinor);
  if (input.netBalanceMinor === 0) {
    return err(validationError("lending.settled", "There is no outstanding balance."));
  }
  if (input.amountMinor <= 0) {
    return err(validationError("lending.amount", "Enter an amount greater than zero."));
  }

  const kind: LendingKind = input.netBalanceMinor > 0 ? "repaymentReceived" : "repaymentMade";
  const transactionType = lendingTransactionType(kind);

  return ok({
    kind,
    amountMinor: input.amountMinor,
    entry: {
      amountMinor: input.amountMinor,
      occurredAt: input.occurredAt,
      localDate: input.localDate,
      note: input.note,
      kind,
      personId: input.personId,
    },
    transaction: {
      amountMinor: input.amountMinor,
      occurredAt: input.occurredAt,
      localDate: input.localDate,
      note: input.note,
      type: transactionType,
      accountId: input.accountId,
      isSplit: false,
      isLendingRepayment: true,
      isCardPaymentSettlement: false,
    },
  });
}
