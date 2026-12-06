/** FP-6 recurring lifecycle + schedule regeneration. */
import type { Cadence, LocalDate, RecurringPayment, UUID } from "@/domain/models/entities";
import {
  cancelRecurringPayment,
  generateRecurringOccurrences,
  pauseRecurringPayment,
  reactivateRecurringPayment,
  regenerateFutureUnpaid,
  restartRecurringPayment,
  type LifecyclePlan,
} from "@/domain/services/recurring";
import { err, ok, toAppError, type AppError, type Result } from "@/lib/result";

import { runUnitOfWork } from "./unit-of-work";
import type { RepoContext } from "./run";

export type CreateRecurringInput = {
  readonly name: string;
  readonly expectedAmountMinor: number;
  readonly cadence: Cadence;
  readonly startDate: LocalDate;
  readonly categoryId?: UUID;
  readonly accountId?: UUID;
  readonly isSubscription?: boolean;
  readonly isNecessary?: boolean;
  readonly isActive?: boolean;
  readonly autopayEnabled?: boolean;
  readonly isIncome?: boolean;
  readonly personId?: UUID;
};

function validateRecurring(input: CreateRecurringInput): AppError | null {
  if (!input.name.trim())
    return { kind: "validation", code: "recurring.name", message: "Name required." };
  if (!Number.isSafeInteger(input.expectedAmountMinor) || input.expectedAmountMinor <= 0)
    return {
      kind: "validation",
      code: "recurring.amount",
      message: "Amount must be a positive whole amount.",
    };
  return null;
}

export async function createRecurringWithSchedule(
  ctx: RepoContext,
  input: CreateRecurringInput,
  today: LocalDate,
): Promise<Result<{ payment: RecurringPayment; occurrences: number }>> {
  const v = validateRecurring(input);
  if (v) return err(v);
  try {
    const outcome = await runUnitOfWork(ctx, async (uow) => {
      const payment = await uow.recurringPayments.create({
        name: input.name.trim(),
        expectedAmountMinor: input.expectedAmountMinor,
        cadence: input.cadence,
        startDate: input.startDate,
        ...(input.categoryId ? { categoryId: input.categoryId } : {}),
        ...(input.accountId ? { accountId: input.accountId } : {}),
        isSubscription: input.isSubscription ?? false,
        ...(input.isNecessary !== undefined ? { isNecessary: input.isNecessary } : {}),
        isActive: input.isActive ?? true,
        autopayEnabled: input.autopayEnabled ?? false,
        isIncome: input.isIncome ?? false,
        isPaused: false,
        ...(input.personId ? { personId: input.personId } : {}),
      });
      const drafts = generateRecurringOccurrences({ payment, today });
      for (const draft of drafts) await uow.recurringOccurrences.create(draft);
      await uow.rebuildEvents();
      return { payment, occurrences: drafts.length };
    });
    return ok(outcome);
  } catch (thrown) {
    return err(appErr(thrown, "Recurring payment could not be created."));
  }
}

async function applyLifecycle(
  ctx: RepoContext,
  id: UUID,
  fn: (
    p: RecurringPayment,
    occ: readonly import("@/domain/models/entities").RecurringOccurrence[],
    today: LocalDate,
  ) => LifecyclePlan,
  today: LocalDate,
): Promise<Result<{ id: UUID }>> {
  try {
    await runUnitOfWork(ctx, async (uow) => {
      const payment = await uow.recurringPayments.get(id);
      if (!payment) throw new Error("recurring payment not found");
      const occurrences = await uow.recurringOccurrences.listByParent(id);
      const plan = fn(payment, occurrences, today);
      for (const rid of plan.removeIds) await uow.recurringOccurrences.remove(rid);
      await uow.recurringPayments.put(plan.payment);
      for (const draft of plan.add) await uow.recurringOccurrences.create(draft);
      await uow.rebuildEvents();
    });
    return ok({ id });
  } catch (thrown) {
    return err(appErr(thrown, "Lifecycle change could not be saved."));
  }
}

export function pauseRecurring(ctx: RepoContext, id: UUID, today: LocalDate) {
  return applyLifecycle(ctx, id, pauseRecurringPayment, today);
}
export function cancelRecurring(ctx: RepoContext, id: UUID, today: LocalDate) {
  return applyLifecycle(ctx, id, cancelRecurringPayment, today);
}
export function restartRecurring(
  ctx: RepoContext,
  id: UUID,
  today: LocalDate,
  resumeDate?: LocalDate,
) {
  return applyLifecycle(
    ctx,
    id,
    (p, occ, t) => restartRecurringPayment({ ...p, startDate: resumeDate ?? p.startDate }, occ, t),
    today,
  );
}
export function reactivateRecurring(ctx: RepoContext, id: UUID, today: LocalDate) {
  return applyLifecycle(ctx, id, reactivateRecurringPayment, today);
}

export async function updateRecurringWithRegen(
  ctx: RepoContext,
  id: UUID,
  patch: Partial<RecurringPayment>,
  today: LocalDate,
): Promise<Result<{ id: UUID }>> {
  try {
    await runUnitOfWork(ctx, async (uow) => {
      const existing = await uow.recurringPayments.get(id);
      if (!existing) throw new Error("recurring payment not found");
      const occurrences = await uow.recurringOccurrences.listByParent(id);
      const next = { ...existing, ...patch, id };
      // reconstruct full payment for regen
      const regen = regenerateFutureUnpaid(next, occurrences, today);
      for (const rid of regen.removeIds) await uow.recurringOccurrences.remove(rid);
      await uow.recurringPayments.update(id, patch);
      const after = await uow.recurringPayments.get(id);
      if (after) {
        for (const draft of regen.add) await uow.recurringOccurrences.create(draft);
      }
      // NOTE: regen.add computed from `next`; re-apply against `after` if needed
      await uow.rebuildEvents();
    });
    return ok({ id });
  } catch (thrown) {
    return err(appErr(thrown, "Recurring payment could not be updated."));
  }
}

export async function deleteRecurring(ctx: RepoContext, id: UUID): Promise<Result<{ id: UUID }>> {
  try {
    await runUnitOfWork(ctx, (uow) => uow.recurringPayments.remove(id));
    return ok({ id });
  } catch (thrown) {
    return err(appErr(thrown, "Recurring payment could not be deleted."));
  }
}

function appErr(thrown: unknown, message: string): AppError {
  return toAppError(thrown, { kind: "storage", code: "storage.unavailable", message });
}
