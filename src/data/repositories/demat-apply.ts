/**
 * Explicitly confirmed valuation update; invested amount + history untouched.
 *
 * The confirmed observation is appended to the holding's valuation history
 * (MD08: append-only evidence) and `currentValueMinor`/`lastValuationDate`
 * are re-derived as the latest *eligible confirmed* valuation, not simply the
 * latest write. No ledger transaction, no balance change, no acquisition
 * side effect — valuation-only.
 */
import { newId } from "@/lib/ids";
import { toLocalDate } from "@/domain/dates";
import { runUnitOfWork } from "./unit-of-work";
import type { RepoContext } from "./run";
import type { Investment, UUID } from "@/domain/models/entities";
import {
  appendValuation,
  makeValuation,
  validateValuation,
  valuationSnapshot,
} from "@/domain/services/investment-valuation";

export async function applyConfirmedDematValuation(
  ctx: RepoContext,
  input: {
    investmentId: UUID;
    currentValueMinor: number;
    valuationDate: string;
    upstoxHoldingName?: string;
    confirmed: boolean;
    /** Provenance reference when reliably available (e.g. demat statement). */
    source?: string;
  },
): Promise<Investment> {
  if (!input.confirmed) throw new Error("Explicit confirmation required.");
  const validated = validateValuation({
    marketValueMinor: input.currentValueMinor,
    valuationDate: input.valuationDate,
  });
  if (!validated.ok) throw new Error(validated.reason);

  return runUnitOfWork(ctx, async (uow) => {
    const existing = await uow.investments.get(input.investmentId);
    if (!existing) throw new Error("Investment not found.");

    const entry = makeValuation({
      id: newId(),
      source: input.source ?? undefined,
      valuationDate: validated.valuationDate,
      marketValueMinor: validated.marketValueMinor,
      confirmed: true,
      createdAt: ctx.now(),
    });
    const { investment: withHistory } = appendValuation(existing, entry);
    // Even an idempotent replay re-derives the current snapshot so precedence
    // is always evaluated from the authoritative history.
    const snapshot = valuationSnapshot(withHistory, toLocalDate(ctx.now()));
    const updated = await uow.investments.update(existing.id, {
      currentValueMinor: snapshot.currentValueMinor,
      lastValuationDate: snapshot.lastValuationDate,
      ...(input.upstoxHoldingName ? { upstoxHoldingName: input.upstoxHoldingName } : {}),
      valuations: withHistory.valuations,
    });
    if (!updated) throw new Error("Investment not found.");
    await uow.rebuildEvents();
    return updated;
  });
}
