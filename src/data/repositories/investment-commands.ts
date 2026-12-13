/** FP-8 investment lifecycle + schedule regeneration. */
import type {
  Cadence,
  EntityPatch,
  InstrumentType,
  Investment,
  InvestmentValuation,
  Instant,
  LocalDate,
  Paise,
  UUID,
} from "@/domain/models/entities";
import { generateInvestmentOccurrences, setInvestmentPaused } from "@/domain/services/investment";
import {
  appendValuation,
  makeValuation,
  validateValuation,
  valuationSnapshot,
} from "@/domain/services/investment-valuation";
import { err, ok, toAppError, type AppError, type Result } from "@/lib/result";
import { newId } from "@/lib/ids";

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
      // Route a manual (create-time) valuation through the same historical
      // contract as demat approval: append a confirmed entry and derive the
      // current snapshot from it, so the snapshot and history can never
      // silently diverge. No valuation input ⇒ no history append, no fabricate
      // of dates or provenance for a legacy-less holding.
      const now = ctx.now();
      let currentValue: Paise | undefined;
      let valuationDate: LocalDate | undefined;
      let valuations: readonly InvestmentValuation[] | undefined;
      if (input.currentValueMinor !== undefined) {
        const applied = applyManualValuation(
          {
            id: "create-temp",
            instrumentType: input.instrumentType,
            name: "",
            amountMinor: 0,
            date: today,
            note: "",
            isRecurring: false,
            isActive: true,
            isPaused: false,
            autopayEnabled: false,
            priorAmountMinor: 0,
            createdAt: now,
            updatedAt: now,
            deviceId: ctx.deviceId,
          },
          input.currentValueMinor,
          input.lastValuationDate,
          today,
          now,
        );
        currentValue = applied.currentValueMinor;
        valuationDate = applied.lastValuationDate;
        valuations = applied.valuations;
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
        ...(currentValue !== undefined ? { currentValueMinor: currentValue } : {}),
        ...(valuationDate ? { lastValuationDate: valuationDate } : {}),
        ...(valuations ? { valuations } : {}),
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
      // Route a manual (edit-time) valuation through the same historical
      // contract as demat approval: append a confirmed entry and re-derive the
      // snapshot, never overwriting history by import order. An unrelated edit
      // (no valuation input) leaves the existing snapshot and history untouched.
      let valuationPatch:
        | {
            currentValueMinor: Paise | undefined;
            lastValuationDate: LocalDate | undefined;
            valuations: readonly InvestmentValuation[] | undefined;
          }
        | undefined;
      if (patch.currentValueMinor !== undefined || patch.lastValuationDate !== undefined) {
        const applied = applyManualValuation(
          existing,
          patch.currentValueMinor,
          patch.lastValuationDate,
          today,
          ctx.now(),
        );
        valuationPatch = applied;
      }

      const restPatch = { ...patch } as EntityPatch<Investment>;
      delete restPatch.currentValueMinor;
      delete restPatch.lastValuationDate;
      await uow.investments.update(id, {
        ...restPatch,
        ...(valuationPatch ? { currentValueMinor: valuationPatch.currentValueMinor } : {}),
        ...(valuationPatch && valuationPatch.lastValuationDate !== undefined
          ? { lastValuationDate: valuationPatch.lastValuationDate }
          : {}),
        ...(valuationPatch ? { valuations: valuationPatch.valuations } : {}),
      });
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

export type ResolveInvestmentValuationInput = {
  readonly investmentId: UUID;
  /** The conflicting valuation date. */
  readonly valuationDate: LocalDate;
  /** Existing confirmed evidence to select, when selecting an existing record. */
  readonly resolvedValuationId?: UUID;
  /** Explicitly confirmed manual value, when not selecting existing evidence. */
  readonly resolvedMarketValueMinor: Paise;
};

/**
 * Deliberately resolve a same-date valuation conflict (MD15). The resolution:
 * identifies the holding and conflict date, selects the existing evidence or
 * an explicitly confirmed manual value, preserves every historical evidence
 * record and stable id, and is idempotent when the same identified operation
 * is replayed. It never silently resolves unrelated conflicts and never
 * overwrites newer eligible confirmed valuation evidence.
 */
export async function resolveInvestmentValuationConflict(
  ctx: RepoContext,
  input: ResolveInvestmentValuationInput,
): Promise<Result<{ id: UUID }>> {
  try {
    return await runUnitOfWork(ctx, async (uow) => {
      const existing = await uow.investments.get(input.investmentId);
      if (!existing) throw new Error("Investment not found.");

      const vals = existing.valuations ?? [];
      const atDate = vals.filter(
        (v) => v.confirmed && v.valuationDate === input.valuationDate,
      );
      if (atDate.length < 2) throw new Error("No same-date valuation conflict to resolve.");
      const amounts = new Set(atDate.map((v) => v.marketValueMinor));
      if (amounts.size < 2) throw new Error("No conflicting amounts on this date.");

      const validated = validateValuation({
        marketValueMinor: input.resolvedMarketValueMinor,
        valuationDate: input.valuationDate,
      });
      if (!validated.ok) throw new Error(validated.reason);

      if (input.resolvedValuationId !== undefined) {
        const selected = atDate.find((v) => v.id === input.resolvedValuationId);
        if (!selected || selected.marketValueMinor !== validated.marketValueMinor) {
          throw new Error(
            "Selected evidence does not exist on this date or does not match the resolved amount.",
          );
        }
      }

      const conflict: Investment["valuationConflict"] = {
        valuationDate: input.valuationDate,
        resolved: true,
        ...(input.resolvedValuationId
          ? { resolvedValuationId: input.resolvedValuationId }
          : {}),
        resolvedMarketValueMinor: validated.marketValueMinor,
        conflictingAmounts: [...amounts].sort((a, b) => a - b),
      };
      await uow.investments.update(input.investmentId, { valuationConflict: conflict });
      await uow.rebuildEvents();
      return ok({ id: input.investmentId });
    });
  } catch (thrown) {
    return err(appErr(thrown, "Valuation conflict could not be resolved."));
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

/**
 * Apply a manual (create/edit-time) valuation through the same historical
 * contract as demat approval (`applyConfirmedDematValuation`, MD08).
 *
 * - A new currentValueMinor appends a confirmed manual entry (no external
 *   provenance, never fabricated) and re-derives the current snapshot as the
 *   latest eligible confirmed valuation, so snapshot and history never
 *   silently diverge.
 * - No valuation input ⇒ the existing snapshot (legacy values included) is
 *   preserved unchanged and no history is appended (unrelated edits stay
 *   history-free; unchanged values are idempotent via `appendValuation`).
 */
function applyManualValuation(
  investment: Investment,
  currentValueMinor: Paise | undefined,
  lastValuationDate: LocalDate | undefined,
  today: LocalDate,
  now: Instant,
): {
  currentValueMinor: Paise | undefined;
  lastValuationDate: LocalDate | undefined;
  valuations: readonly InvestmentValuation[] | undefined;
} {
  if (currentValueMinor === undefined) {
    return {
      currentValueMinor: investment.currentValueMinor,
      lastValuationDate: investment.lastValuationDate,
      valuations: investment.valuations,
    };
  }

  // Unchanged valuation input (a prefilled form resubmission on an unrelated
  // edit) is not a valuation operation: never fabricate a dated history entry
  // — in particular not for a legacy value that has no reliable date.
  if (
    currentValueMinor === investment.currentValueMinor &&
    (lastValuationDate ?? undefined) === (investment.lastValuationDate ?? undefined)
  ) {
    return {
      currentValueMinor: investment.currentValueMinor,
      lastValuationDate: investment.lastValuationDate,
      valuations: investment.valuations,
    };
  }

  const validated = validateValuation({
    marketValueMinor: currentValueMinor,
    valuationDate: lastValuationDate ?? today,
  });
  if (!validated.ok) throw new Error(validated.reason);

  const entry = makeValuation({
    id: newId(),
    source: undefined, // manual entry: no external provenance; never fabricated
    valuationDate: lastValuationDate ?? today,
    marketValueMinor: validated.marketValueMinor,
    confirmed: true,
    createdAt: now,
  });
  const { investment: withHistory } = appendValuation(investment, entry);
  const snapshot = valuationSnapshot(withHistory, today);
  return {
    currentValueMinor: snapshot.currentValueMinor,
    lastValuationDate: snapshot.lastValuationDate,
    valuations: withHistory.valuations,
  };
}
