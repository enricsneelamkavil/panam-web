/** Explicitly confirmed valuation update; invested amount + history untouched. */
import type { Investment, UUID } from "@/domain/models/entities";
import { runUnitOfWork } from "./unit-of-work";
import type { RepoContext } from "./run";

export async function applyConfirmedDematValuation(
  ctx: RepoContext,
  input: {
    investmentId: UUID;
    currentValueMinor: number;
    valuationDate: string;
    upstoxHoldingName?: string;
    confirmed: boolean;
  },
): Promise<Investment> {
  if (!input.confirmed) throw new Error("Explicit confirmation required.");
  if (!Number.isSafeInteger(input.currentValueMinor) || input.currentValueMinor < 0)
    throw new Error("Invalid valuation.");
  return runUnitOfWork(ctx, async (uow) => {
    const existing = await uow.investments.get(input.investmentId);
    if (!existing) throw new Error("Investment not found.");
    const updated = await uow.investments.update(input.investmentId, {
      currentValueMinor: input.currentValueMinor,
      lastValuationDate: input.valuationDate,
      ...(input.upstoxHoldingName ? { upstoxHoldingName: input.upstoxHoldingName } : {}),
    });
    if (!updated) throw new Error("Investment not found.");
    await uow.rebuildEvents();
    return updated;
  });
}
