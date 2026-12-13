import { err, ok, validationError, type Result } from "@/lib/result";
import { isLocalDate } from "../dates";
import {
  acquisitionGrossMinor,
  investmentQuantityFromScale,
  normalizeInvestmentDecimal,
  roundInvestmentRatio,
  scaledInvestmentQuantity,
} from "../investment-decimal";
import type {
  DisposalAllocation,
  DisposalEvidence,
  Investment,
  InvestmentDisposal,
  Paise,
} from "../models/entities";
import {
  acquisitionCostMinor,
  acquisitionLotsInOrder,
  directAcquisitionChargesMinor,
  reconcileInvestmentGrossMinor,
  summarizeInvestmentAcquisition,
} from "./investment-lots";

const fail = (code: string, message: string) =>
  err(validationError(`investment.disposal-${code}`, message));
const maxMoney = BigInt(Number.MAX_SAFE_INTEGER);

type AvailableLot = {
  id: string;
  acquiredOn: string;
  units: bigint;
  costMinor: Paise | undefined;
};

function availableLots(holding: HoldingHistory): Result<AvailableLot[]> {
  const summary = summarizeInvestmentAcquisition(holding.acquisition);
  if (!summary.ok) return summary;
  if (summary.value.quantity.status !== "complete") {
    return fail("incomplete", "Confirm the complete acquisition quantity before recording a sale.");
  }
  const lots: AvailableLot[] = [];
  for (const lot of acquisitionLotsInOrder(holding.acquisition?.lots ?? [])) {
    const cost = acquisitionCostMinor(lot);
    if (!cost.ok) return cost;
    lots.push({
      id: lot.id,
      acquiredOn: lot.acquiredOn,
      units: scaledInvestmentQuantity(lot.quantity!),
      costMinor: cost.value,
    });
  }
  return ok(lots);
}

function disposalProceeds(evidence: DisposalEvidence) {
  const calculated =
    evidence.unitPriceDecimal === undefined
      ? ok(undefined)
      : acquisitionGrossMinor(evidence.quantity, evidence.unitPriceDecimal);
  if (!calculated.ok) return calculated;
  const gross = reconcileInvestmentGrossMinor(
    evidence.grossAmountMinor,
    evidence.confirmedGrossAmountMinor,
    calculated.value,
  );
  if (!gross.ok) return gross;
  if (gross.value === undefined)
    return fail("gross", "Enter an execution price or a reported gross amount.");
  const charges = directAcquisitionChargesMinor(evidence.directCharges);
  if (!charges.ok) return charges;
  const netProceedsMinor = gross.value - charges.value;
  if (netProceedsMinor < 0)
    return fail("negative-net", "Direct charges cannot exceed gross proceeds.");
  if (evidence.proceeds.kind !== "historical" && netProceedsMinor === 0)
    return fail("credit", "A proceeds credit requires a positive net amount.");
  return ok({
    ...(calculated.value === undefined ? {} : { calculatedGrossMinor: calculated.value }),
    authoritativeGrossMinor: gross.value,
    netProceedsMinor,
  });
}

type FifoPosition = { lots: AvailableLot[]; first: number };

function allocate(
  position: FifoPosition,
  holdingId: string,
  evidence: DisposalEvidence,
  previousDate?: string,
): Result<InvestmentDisposal> {
  const { id, investmentId, disposedOn, quantity, proceeds } = evidence;
  if (
    !id.trim() ||
    investmentId !== holdingId ||
    !isLocalDate(disposedOn) ||
    disposedOn.startsWith("0000")
  )
    return fail("evidence", "A sale requires a valid identity, holding and date.");
  if (previousDate !== undefined && disposedOn < previousDate)
    return fail(
      "backdated",
      "This sale predates a confirmed sale. Review the holding before recording it.",
    );
  const canonical = normalizeInvestmentDecimal(quantity);
  if (!canonical.ok || canonical.value !== quantity || quantity === "0")
    return fail("quantity", "Enter a positive canonical sale quantity.");
  if (proceeds.kind === "funded" && proceeds.transactionId !== id)
    return fail("credit-id", "The new proceeds credit must use the disposal ID.");
  const amounts = disposalProceeds(evidence);
  if (!amounts.ok) return amounts;

  let remaining = scaledInvestmentQuantity(quantity);
  let allocated = 0;
  let known = true;
  const allocations: DisposalAllocation[] = [];
  for (let index = position.first; index < position.lots.length && remaining > 0n; index++) {
    const lot = position.lots[index]!;
    if (lot.acquiredOn > disposedOn) break;
    const taken = remaining < lot.units ? remaining : lot.units;
    let costMinor: Paise | undefined;
    if (lot.costMinor === undefined) {
      known = false;
    } else {
      costMinor =
        taken === lot.units
          ? lot.costMinor
          : Number(roundInvestmentRatio(BigInt(lot.costMinor) * taken, lot.units));
      lot.costMinor -= costMinor;
      allocated += costMinor;
    }
    allocations.push({
      lotId: lot.id,
      quantity: investmentQuantityFromScale(taken),
      ...(costMinor === undefined ? {} : { costMinor }),
    });
    lot.units -= taken;
    remaining -= taken;
    if (lot.units === 0n) position.first = index + 1;
  }
  if (remaining !== 0n)
    return fail("insufficient", "The holding has insufficient confirmed units on the sale date.");
  return ok({
    ...disposalSourceEvidence(evidence),
    ...amounts.value,
    allocations,
    ...(known
      ? {
          allocatedCostMinor: allocated,
          realizedGainMinor: amounts.value.netProceedsMinor - allocated,
        }
      : {}),
  });
}

function matchesAllocation(recorded: InvestmentDisposal, calculated: InvestmentDisposal): boolean {
  return (
    recorded.calculatedGrossMinor === calculated.calculatedGrossMinor &&
    recorded.authoritativeGrossMinor === calculated.authoritativeGrossMinor &&
    recorded.netProceedsMinor === calculated.netProceedsMinor &&
    recorded.allocatedCostMinor === calculated.allocatedCostMinor &&
    recorded.realizedGainMinor === calculated.realizedGainMinor &&
    recorded.allocations.length === calculated.allocations.length &&
    recorded.allocations.every((row, index) => {
      const expected = calculated.allocations[index]!;
      return (
        row.lotId === expected.lotId &&
        row.quantity === expected.quantity &&
        row.costMinor === expected.costMinor
      );
    })
  );
}

type HoldingHistory = Pick<Investment, "id" | "acquisition" | "disposals" | "deletedAt">;

export function disposalSourceEvidence(recorded: DisposalEvidence): DisposalEvidence {
  const {
    id,
    investmentId,
    disposedOn,
    quantity,
    unitPriceDecimal,
    grossAmountMinor,
    confirmedGrossAmountMinor,
    directCharges,
    proceeds,
  } = recorded;
  return {
    id,
    investmentId,
    disposedOn,
    quantity,
    directCharges,
    proceeds,
    ...(unitPriceDecimal === undefined ? {} : { unitPriceDecimal }),
    ...(grossAmountMinor === undefined ? {} : { grossAmountMinor }),
    ...(confirmedGrossAmountMinor === undefined ? {} : { confirmedGrossAmountMinor }),
  };
}

function replay(holding: HoldingHistory, asOf?: string) {
  const lots = availableLots(holding);
  if (!lots.ok) return lots;
  const position = { lots: lots.value, first: 0 };
  let previousDate: string | undefined;
  const ids = new Set<string>();
  let realized = 0n;
  let unknownCount = 0;
  for (const recorded of holding.disposals ?? []) {
    if (asOf !== undefined && recorded.disposedOn > asOf) break;
    if (ids.has(recorded.id)) return fail("duplicate", "A disposal ID can only be used once.");
    ids.add(recorded.id);
    const plan = allocate(position, holding.id, recorded, previousDate);
    if (!plan.ok) return plan;
    if (!matchesAllocation(recorded, plan.value))
      return fail("allocation", "Confirmed proceeds or allocations do not match FIFO evidence.");
    const { realizedGainMinor } = recorded;
    previousDate = recorded.disposedOn;
    if (realizedGainMinor === undefined) unknownCount++;
    else realized += BigInt(realizedGainMinor);
    if (realized > maxMoney || realized < -maxMoney)
      return fail("overflow", "The realized return total is too large.");
  }
  return ok({ position, ids, previousDate, realized, unknownCount });
}

export function validateInvestmentDisposals(holding: HoldingHistory) {
  if (!holding.disposals?.length) return ok(undefined);
  if (holding.deletedAt !== undefined)
    return fail("holding", "A holding with confirmed disposals cannot be deleted.");
  return replay(holding);
}

export function previewInvestmentDisposal(
  holding: Investment,
  evidence: DisposalEvidence,
): Result<InvestmentDisposal> {
  const previous = replay(holding);
  if (!previous.ok) return previous;
  if (previous.value.ids.has(evidence.id))
    return fail("duplicate", "A disposal ID can only be used once.");
  const plan = allocate(previous.value.position, holding.id, evidence, previous.value.previousDate);
  if (!plan.ok) return plan;
  const total = previous.value.realized + BigInt(plan.value.realizedGainMinor ?? 0);
  if (total > maxMoney || total < -maxMoney)
    return fail("overflow", "The realized return total is too large.");
  return plan;
}

export function investmentPosition(holding: Investment, today: string) {
  const state = replay(holding, today);
  if (!state.ok) return state;
  const {
    position: { lots },
    ids,
    previousDate,
    realized,
    unknownCount,
  } = state.value;
  const eligible = lots.filter((lot) => lot.acquiredOn <= today);
  let units = 0n;
  let knownCostMinor = 0;
  let allKnown = true;
  for (const lot of eligible) {
    if (lot.units === 0n) continue;
    units += lot.units;
    if (lot.costMinor === undefined) allKnown = false;
    else knownCostMinor += lot.costMinor;
  }
  return ok({
    quantity: investmentQuantityFromScale(units),
    remainingCostMinor: allKnown ? knownCostMinor : undefined,
    latestAcquisitionDate: eligible.at(-1)?.acquiredOn,
    latestDisposalDate: previousDate,
    disposalCount: ids.size,
    unknownRealizedCount: unknownCount,
    knownRealizedGainMinor: Number(realized),
  });
}
