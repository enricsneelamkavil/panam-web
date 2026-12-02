/**
 * Split expenses — `05` §4 and `09` §7.2.
 *
 * The parent transaction is charged the full bill to the account, while flow
 * totals count only the user's share. Every other participant gets one
 * `SplitAllocation` plus a `lent` lending entry, exactly like the iOS save
 * path (`AddEditTransactionView.createSplitAllocations`).
 *
 * Rounding uses the shared largest-remainder allocator: shares always sum to
 * the total, and equal remainders go to the earliest participant (the user is
 * first). This resolves the previously unspecified X-7 rounding choice.
 */

import { err, ok, validationError, type Result } from "@/lib/result";

import { allocate, assertPaise, type Paise } from "../money";
import type {
  Draft,
  Instant,
  LendingEntry,
  LocalDate,
  SplitAllocation,
  UUID,
} from "../models/entities";

export type SplitShare = {
  readonly personId: UUID;
  readonly amountMinor: Paise;
};

export type SplitPlan = {
  readonly totalMinor: Paise;
  readonly myPortionMinor: Paise;
  readonly shares: readonly SplitShare[];
  readonly allocations: readonly Draft<SplitAllocation>[];
  readonly lendingEntries: readonly Draft<LendingEntry>[];
};

/** Equal split across the user plus every participant; the user is first. */
export function splitEqually(totalMinor: Paise, personIds: readonly UUID[]): SplitShare[] {
  const weights = [1, ...personIds.map(() => 1)];
  const amounts = allocate(totalMinor, weights);
  const participantShares = amounts.slice(1);
  return personIds.map((personId, index) => ({
    personId,
    amountMinor: participantShares[index] ?? 0,
  }));
}

/**
 * Weighted split across participants with an explicit user weight. Weights
 * are non-negative integers (use basis points for percentages).
 */
export function splitByWeights(
  totalMinor: Paise,
  userWeight: number,
  participants: readonly { personId: UUID; weight: number }[],
): SplitShare[] {
  const amounts = allocate(totalMinor, [userWeight, ...participants.map((entry) => entry.weight)]);
  return participants.map((entry, index) => ({
    personId: entry.personId,
    amountMinor: amounts[index + 1] ?? 0,
  }));
}

/** Explicit participant amounts plus the user's residual share. */
export function splitByAmounts(
  totalMinor: Paise,
  shares: readonly SplitShare[],
): Result<{ myPortionMinor: Paise; shares: readonly SplitShare[] }> {
  assertPaise(totalMinor);
  for (const share of shares) {
    assertPaise(share.amountMinor);
    if (share.amountMinor < 0) {
      return err(validationError("split.negative", "A split share cannot be negative."));
    }
  }
  const allocated = shares.reduce((total, share) => total + share.amountMinor, 0);
  if (allocated > totalMinor) {
    return err(validationError("split.over-total", "Shares cannot exceed the total."));
  }
  return ok({ myPortionMinor: totalMinor - allocated, shares });
}

export type BuildSplitPlanInput = {
  readonly totalMinor: Paise;
  readonly myPortionMinor: Paise;
  readonly shares: readonly SplitShare[];
  readonly transactionId: UUID;
  readonly occurredAt: Instant;
  readonly localDate: LocalDate;
  readonly note: string;
};

/**
 * Builds the allocation and lending-entry drafts for a split. All three
 * portions (user + participants) must reconcile to the total.
 */
export function buildSplitPlan(input: BuildSplitPlanInput): Result<SplitPlan> {
  assertPaise(input.totalMinor);
  assertPaise(input.myPortionMinor);

  if (input.totalMinor <= 0) {
    return err(validationError("split.total", "The bill must be greater than zero."));
  }
  if (input.myPortionMinor < 0) {
    return err(validationError("split.my-portion", "Your share cannot be negative."));
  }
  if (input.shares.length === 0) {
    return err(validationError("split.participants", "Add at least one person to split with."));
  }

  let allocated = input.myPortionMinor;
  for (const share of input.shares) {
    assertPaise(share.amountMinor);
    if (share.amountMinor < 0) {
      return err(validationError("split.negative", "A split share cannot be negative."));
    }
    allocated += share.amountMinor;
  }
  if (allocated !== input.totalMinor) {
    return err(
      validationError("split.mismatch", "Shares and your portion must add up to the total."),
    );
  }

  const allocations = input.shares.map<Draft<SplitAllocation>>((share) => ({
    amountMinor: share.amountMinor,
    personId: share.personId,
    transactionId: input.transactionId,
  }));

  const lendingEntries = input.shares.map<Draft<LendingEntry>>((share) => ({
    amountMinor: share.amountMinor,
    occurredAt: input.occurredAt,
    localDate: input.localDate,
    note: input.note,
    kind: "lent",
    personId: share.personId,
    sourceTransactionId: input.transactionId,
  }));

  return ok({
    totalMinor: input.totalMinor,
    myPortionMinor: input.myPortionMinor,
    shares: input.shares,
    allocations,
    lendingEntries,
  });
}
