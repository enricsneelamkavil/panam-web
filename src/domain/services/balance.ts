/**
 * Account balance mechanics — ported from
 * `Panam/Models/Account+BalanceAdjustment.swift` (`05` §2, `09` §8).
 *
 * All balances are signed integer paise. A credit card's balance is positive
 * when money is owed, so every delta is inverted for cards.
 */

import { invariant } from "@/lib/assert";

import { assertPaise, type Paise } from "../money";
import type { Account, AccountType, TransactionType } from "../models/entities";
import { isIncomeLike } from "../models/enums";

/**
 * Signed change a transaction of `amountMinor` and `type` applies to an
 * account of `accountType`.
 *
 * `adjustment` bypasses direction entirely: its stored amount is already
 * signed and is applied as-is, exactly like the iOS implementation.
 */
export function balanceDelta(
  accountType: AccountType,
  amountMinor: Paise,
  type: TransactionType,
): Paise {
  assertPaise(amountMinor);
  if (type === "adjustment") return amountMinor;
  invariant(amountMinor >= 0, "Non-adjustment transaction amounts must be positive");
  const direction = isIncomeLike(type) ? 1 : -1;
  switch (accountType) {
    case "bank":
    case "cash":
    case "wallet":
      return amountMinor * direction;
    case "creditCard":
      return -amountMinor * direction;
  }
}

/** Returns a copy of `account` with the transaction applied. */
export function applyTransaction(
  account: Account,
  amountMinor: Paise,
  type: TransactionType,
): Account {
  return {
    ...account,
    balanceMinor: account.balanceMinor + balanceDelta(account.type, amountMinor, type),
  };
}

/** Returns a copy of `account` with a previously applied transaction reversed. */
export function reverseTransaction(
  account: Account,
  amountMinor: Paise,
  type: TransactionType,
): Account {
  return {
    ...account,
    balanceMinor: account.balanceMinor - balanceDelta(account.type, amountMinor, type),
  };
}

export type TransferDeltas = {
  readonly sourceDeltaMinor: Paise;
  readonly destinationDeltaMinor: Paise;
};

/**
 * Transfer legs: the source moves as an expense, the destination as income.
 * `cashWithdrawal` is transfer-like and follows the same rule.
 */
export function transferDeltas(
  sourceType: AccountType,
  destinationType: AccountType,
  amountMinor: Paise,
): TransferDeltas {
  assertPaise(amountMinor);
  invariant(amountMinor >= 0, "Transfer amounts must be positive");
  return {
    sourceDeltaMinor: balanceDelta(sourceType, amountMinor, "expense"),
    destinationDeltaMinor: balanceDelta(destinationType, amountMinor, "income"),
  };
}

/** Applies both legs of a transfer to the supplied accounts. */
export function applyTransfer(
  source: Account,
  destination: Account,
  amountMinor: Paise,
): { source: Account; destination: Account } {
  const deltas = transferDeltas(source.type, destination.type, amountMinor);
  // A transfer to the SAME account must not create/destroy money (`09` §6.4):
  // both legs net to zero; otherwise the second `put` would clobber the first.
  if (source.id === destination.id) {
    return { source, destination: source };
  }
  return {
    source: { ...source, balanceMinor: source.balanceMinor + deltas.sourceDeltaMinor },
    destination: {
      ...destination,
      balanceMinor: destination.balanceMinor + deltas.destinationDeltaMinor,
    },
  };
}

/**
 * Reverses both legs. When the destination was deleted, iOS reverses only the
 * source leg; pass `null` for a missing destination to reproduce that.
 */
export function reverseTransfer(
  source: Account,
  destination: Account | null,
  amountMinor: Paise,
): { source: Account; destination: Account | null } {
  const deltas = transferDeltas(source.type, destination?.type ?? "bank", amountMinor);
  // Reversing a transfer to the SAME account restores nothing extra (`09` §6.4).
  if (destination && source.id === destination.id) {
    return { source, destination: source };
  }
  return {
    source: { ...source, balanceMinor: source.balanceMinor - deltas.sourceDeltaMinor },
    destination: destination
      ? { ...destination, balanceMinor: destination.balanceMinor - deltas.destinationDeltaMinor }
      : null,
  };
}

/** The direct card-balance mutation performed by `CardPayment.record`. */
export function cardPaymentCardDelta(amountMinor: Paise): Paise {
  assertPaise(amountMinor);
  invariant(amountMinor >= 0, "Card payment amounts must be positive");
  return -amountMinor;
}
