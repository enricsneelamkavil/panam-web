/** FP-8 investment lifecycle + schedule regeneration. */
import type {
  Cadence,
  EntityPatch,
  InstrumentType,
  Investment,
  LocalDate,
  UUID,
} from "@/domain/models/entities";
import { generateInvestmentOccurrences, setInvestmentPaused } from "@/domain/services/investment";
import { err, ok, toAppError, type AppError, type Result } from "@/lib/result";

import { runUnitOfWork } from "./unit-of-work";
import type { RepoContext } from "./run";

export type CreateInvestmentInput = {
  readonly instrumentType: InstrumentType;
  readonly name: string;
  readonly amountMinor: number;
  readonly date: LocalDate;
  readonly note?: string;
  readonly accountId?: UUID;
  readonly linkedTransactionId?: UUID;
  readonly isRecurring?: boolean;
  readonly isActive?: boolean;
  readonly isPaused?: boolean;
  readonly cadence?: Cadence;
  readonly autopayEnabled?: boolean;
  readonly priorAmountMinor?: number;
  readonly currentValueMinor?: number;
  readonly lastValuationDate?: LocalDate;
  readonly upstoxHoldingName?: string;
};

export async function createInvestmentWithSchedule(
  ctx: RepoContext,
  input: CreateInvestmentInput,
  today: LocalDate,
): Promise<Result<{ investment: Investment; occurrences: number }>> {
  if (!input.name.trim())
    return err({ kind: "validation", code: "investment.name", message: "Name required." });
  if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor < 0)
    return err({
      kind: "validation",
      code: "investment.amount",
      message: "Amount must be a non-negative whole amount.",
    });
  try {
    const outcome = await runUnitOfWork(ctx, async (uow) => {
      if (input.accountId) {
        const a = await uow.ctx.db.accounts.get(input.accountId);
        if (!a) throw new Error("account not found");
      }
      const investment = await uow.investments.create({
        instrumentType: input.instrumentType,
        name: input.name.trim(),
        amountMinor: input.amountMinor,
        date: input.date,
        note: input.note ?? "",
        ...(input.accountId ? { accountId: input.accountId } : {}),
        ...(input.linkedTransactionId ? { linkedTransactionId: input.linkedTransactionId } : {}),
        isRecurring: input.isRecurring ?? false,
        isActive: input.isActive ?? true,
        isPaused: input.isPaused ?? false,
        ...(input.isRecurring && input.cadence ? { cadence: input.cadence } : {}),
        autopayEnabled: input.autopayEnabled ?? false,
        priorAmountMinor: input.priorAmountMinor ?? 0,
        ...(input.currentValueMinor !== undefined
          ? { currentValueMinor: input.currentValueMinor }
          : {}),
        ...(input.lastValuationDate ? { lastValuationDate: input.lastValuationDate } : {}),
        ...(input.upstoxHoldingName ? { upstoxHoldingName: input.upstoxHoldingName } : {}),
      });
      const drafts = generateInvestmentOccurrences({ investment, today });
      for (const draft of drafts) await uow.investmentOccurrences.create(draft);
      await uow.rebuildEvents();
      return { investment, occurrences: drafts.length };
    });
    return ok(outcome);
  } catch (thrown) {
    return err(appErr(thrown, "Investment could not be created."));
  }
}

export async function setPaused(
  ctx: RepoContext,
  id: UUID,
  paused: boolean,
  today: LocalDate,
): Promise<Result<{ id: UUID }>> {
  try {
    await runUnitOfWork(ctx, async (uow) => {
      const investment = await uow.investments.get(id);
      if (!investment) throw new Error("investment not found");
      const occurrences = await uow.investmentOccurrences.listByParent(id);
      const plan = setInvestmentPaused(investment, occurrences, today, paused);
      for (const rid of plan.removeIds) await uow.investmentOccurrences.remove(rid);
      await uow.investments.put(plan.investment);
      for (const draft of plan.add) await uow.investmentOccurrences.create(draft);
      await uow.rebuildEvents();
    });
    return ok({ id });
  } catch (thrown) {
    return err(appErr(thrown, "Pause/resume could not be saved."));
  }
}

export async function updateInvestmentPreservingPaid(
  ctx: RepoContext,
  id: UUID,
  patch: EntityPatch<Investment>,
  today: LocalDate,
): Promise<Result<{ id: UUID }>> {
  try {
    await runUnitOfWork(ctx, async (uow) => {
      const existing = await uow.investments.get(id);
      if (!existing) throw new Error("investment not found");
      const occurrences = await uow.investmentOccurrences.listByParent(id);
      await uow.investments.update(id, patch);
      const after = await uow.investments.get(id);
      // preserve contributed history; regenerate future uncontributed safely; no silent reversal
      const futureUncontributed = occurrences.filter((o) => !o.isContributed && o.dueDate > today);
      for (const o of futureUncontributed) await uow.investmentOccurrences.remove(o.id);
      if (after?.isRecurring && after.isActive && !after.isPaused && after.cadence) {
        const remaining = occurrences
          .filter((o) => o.isContributed || o.dueDate <= today)
          .map((o) => o.dueDate);
        const drafts = generateInvestmentOccurrences({
          investment: after,
          today,
          existingDueDates: [
            ...remaining,
            ...occurrences.filter((o) => !futureUncontributed.includes(o)).map((o) => o.dueDate),
          ],
        });
        for (const draft of drafts) await uow.investmentOccurrences.create(draft);
      }
      await uow.rebuildEvents();
    });
    return ok({ id });
  } catch (thrown) {
    return err(appErr(thrown, "Investment could not be updated."));
  }
}

export async function deleteInvestment(ctx: RepoContext, id: UUID): Promise<Result<{ id: UUID }>> {
  try {
    await runUnitOfWork(ctx, (uow) => uow.investments.remove(id));
    return ok({ id });
  } catch (thrown) {
    return err(appErr(thrown, "Investment could not be deleted."));
  }
}

function appErr(thrown: unknown, message: string): AppError {
  return toAppError(thrown, { kind: "storage", code: "storage.unavailable", message });
}
