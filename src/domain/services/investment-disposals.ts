import { err, ok, validationError, type Result } from "@/lib/result";
import { isLocalDate } from "../dates";
import { normalizeIsin } from "../import/securityIdentity";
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
  InvestmentTransfer,
  InvestmentTransferEvidence,
  InvestmentLot,
  TransferAllocation,
  Paise,
} from "../models/entities";
import {
  authoritativeAcquisitionGrossMinor,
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
  grossAmountMinor?: Paise;
  directCharges?: NonNullable<InvestmentLot["directCharges"]>;
};

export function transferAllocationCostMinor(
  allocation: Pick<TransferAllocation, "grossAmountMinor" | "directCharges">,
): Paise | undefined {
  if (allocation.grossAmountMinor === undefined || !allocation.directCharges?.complete)
    return undefined;
  return allocation.directCharges.items.reduce(
    (total, { amountMinor }) => total + amountMinor,
    allocation.grossAmountMinor,
  );
}

const incompleteUnits = () =>
  fail(
    "incomplete",
    "Confirm the complete acquisition quantity before selling or transferring units out.",
  );

function availableLots(holding: HoldingHistory, allowIncomplete: boolean) {
  const summary = summarizeInvestmentAcquisition(holding.acquisition);
  if (!summary.ok) return summary;
  const quantityComplete = summary.value.quantity.status === "complete";
  if (!quantityComplete && !allowIncomplete) return incompleteUnits();
  const lots: AvailableLot[] = [];
  for (const lot of holding.acquisition?.lots ?? []) {
    if (lot.quantity === undefined) continue;
    const gross = authoritativeAcquisitionGrossMinor(lot);
    if (!gross.ok) return gross;
    lots.push({
      id: lot.id,
      acquiredOn: lot.acquiredOn,
      units: scaledInvestmentQuantity(lot.quantity),
      ...(gross.value === undefined ? {} : { grossAmountMinor: gross.value }),
      ...(lot.directCharges === undefined ? {} : { directCharges: lot.directCharges }),
    });
  }
  return ok({ lots: lots.sort(compareLots), quantityComplete });
}

function compareLots(a: AvailableLot, b: AvailableLot) {
  if (a.acquiredOn !== b.acquiredOn) return a.acquiredOn < b.acquiredOn ? -1 : 1;
  return a.id < b.id ? -1 : a.id === b.id ? 0 : 1;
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

/** Split the cumulative paise amounts so each component and their total conserve residuals. */
function takeLot(lot: AvailableLot, units: bigint): TransferAllocation {
  let cumulative = 0n;
  let allocated = 0n;
  function split(amountMinor: Paise) {
    cumulative += BigInt(amountMinor);
    const rounded = roundInvestmentRatio(cumulative * units, lot.units);
    const amount = Number(rounded - allocated);
    allocated = rounded;
    return amount;
  }
  const gross = lot.grossAmountMinor === undefined ? undefined : split(lot.grossAmountMinor);
  if (gross !== undefined) lot.grossAmountMinor! -= gross;
  const charges = lot.directCharges;
  const items = charges?.items.map(({ description, amountMinor }) => ({
    description,
    amountMinor: split(amountMinor),
  }));
  if (charges && items) {
    lot.directCharges = {
      complete: charges.complete,
      items: charges.items.map(({ description, amountMinor }, index) => ({
        description,
        amountMinor: amountMinor - items[index]!.amountMinor,
      })),
    };
  }
  lot.units -= units;
  return {
    lotId: lot.id,
    acquiredOn: lot.acquiredOn,
    quantity: investmentQuantityFromScale(units),
    ...(gross === undefined ? {} : { grossAmountMinor: gross }),
    ...(charges && items ? { directCharges: { complete: charges.complete, items } } : {}),
  };
}

function allocateLots(position: FifoPosition, quantity: string, on: string) {
  let remaining = scaledInvestmentQuantity(quantity);
  const allocations: TransferAllocation[] = [];
  for (let index = position.first; index < position.lots.length && remaining > 0n; index++) {
    const lot = position.lots[index]!;
    if (lot.acquiredOn > on) break;
    if (lot.units === 0n) continue;
    const taken = remaining < lot.units ? remaining : lot.units;
    allocations.push(takeLot(lot, taken));
    remaining -= taken;
    if (lot.units === 0n) position.first = index + 1;
  }
  return remaining === 0n ? allocations : null;
}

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

  const taken = allocateLots(position, quantity, disposedOn);
  if (!taken)
    return fail("insufficient", "The holding has insufficient confirmed units on the sale date.");
  let allocated = 0n;
  let known = true;
  const allocations: DisposalAllocation[] = taken.map((allocation) => {
    const { lotId, quantity } = allocation;
    const costMinor = transferAllocationCostMinor(allocation);
    if (costMinor === undefined) known = false;
    else allocated += BigInt(costMinor);
    return { lotId, quantity, ...(costMinor === undefined ? {} : { costMinor }) };
  });
  if (allocated > maxMoney) return fail("overflow", "The allocated sale basis is too large.");
  return ok({
    ...disposalSourceEvidence(evidence),
    ...amounts.value,
    allocations,
    ...(known
      ? {
          allocatedCostMinor: Number(allocated),
          realizedGainMinor: amounts.value.netProceedsMinor - Number(allocated),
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

type HoldingHistory = Pick<
  Investment,
  "id" | "acquisition" | "disposals" | "transfers" | "deletedAt"
>;

export function disposalSourceEvidence(recorded: DisposalEvidence): DisposalEvidence {
  const {
    id,
    investmentId,
    disposedOn,
    sourceEvidence,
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
    ...(sourceEvidence === undefined ? {} : { sourceEvidence }),
    ...(unitPriceDecimal === undefined ? {} : { unitPriceDecimal }),
    ...(grossAmountMinor === undefined ? {} : { grossAmountMinor }),
    ...(confirmedGrossAmountMinor === undefined ? {} : { confirmedGrossAmountMinor }),
  };
}

const transferFail = (code: string, message: string) =>
  err(validationError(`investment.transfer-${code}`, message));

function validTransferEvidence(evidence: InvestmentTransferEvidence) {
  const quantity = normalizeInvestmentDecimal(evidence.quantity);
  return (
    evidence.id.trim().length > 0 &&
    evidence.sourceId !== evidence.destinationId &&
    isLocalDate(evidence.transferredOn) &&
    !evidence.transferredOn.startsWith("0000") &&
    quantity.ok &&
    quantity.value === evidence.quantity &&
    evidence.quantity !== "0"
  );
}

function sameTransferAllocation(a: TransferAllocation, b: TransferAllocation) {
  const charges = a.directCharges;
  const expected = b.directCharges;
  return (
    a.lotId === b.lotId &&
    a.acquiredOn === b.acquiredOn &&
    a.quantity === b.quantity &&
    a.grossAmountMinor === b.grossAmountMinor &&
    charges?.complete === expected?.complete &&
    charges?.items.length === expected?.items.length &&
    (!charges ||
      charges.items.every(
        ({ description, amountMinor }, index) =>
          description === expected?.items[index]?.description &&
          amountMinor === expected?.items[index]?.amountMinor,
      ))
  );
}

export function incomingTransferLots(transfer: InvestmentTransfer): InvestmentLot[] {
  return transfer.allocations.map(
    ({ acquiredOn, quantity, grossAmountMinor, directCharges }, index) => ({
      id: `transfer:${transfer.id}:${index}`,
      acquiredOn,
      quantity,
      ...(grossAmountMinor === undefined ? {} : { grossAmountMinor }),
      ...(directCharges === undefined ? {} : { directCharges }),
    }),
  );
}

function receiveLots(position: FifoPosition, transfer: InvestmentTransfer) {
  const ids = new Set(position.lots.map(({ id }) => id));
  for (const { id, acquiredOn, quantity, grossAmountMinor, directCharges } of incomingTransferLots(
    transfer,
  )) {
    if (ids.has(id) || acquiredOn > transfer.transferredOn || quantity === "0")
      return transferFail("incoming", "The incoming transfer lots are invalid.");
    position.lots.push({
      id,
      acquiredOn,
      units: scaledInvestmentQuantity(quantity!),
      ...(grossAmountMinor === undefined ? {} : { grossAmountMinor }),
      ...(directCharges === undefined ? {} : { directCharges }),
    });
  }
  position.lots.sort(compareLots);
  position.first = Math.max(
    0,
    position.lots.findIndex(({ units }) => units > 0n),
  );
  return positionTotals(
    position.lots.filter(({ acquiredOn }) => acquiredOn <= transfer.transferredOn),
  );
}

function replay(holding: HoldingHistory, asOf?: string, allowIncomplete = false) {
  const available = availableLots(holding, allowIncomplete);
  if (!available.ok) return available;
  const { lots, quantityComplete } = available.value;
  const position = { lots, first: 0 };
  let previousDate: string | undefined;
  let latestDisposalDate: string | undefined;
  let latestTransferDate: string | undefined;
  const ids = new Set<string>();
  const transferIds = new Set<string>();
  let realized = 0n;
  let unknownCount = 0;
  const sales = holding.disposals ?? [];
  let saleIndex = 0;

  for (const transfer of [...(holding.transfers ?? []), undefined]) {
    const outgoing = transfer?.sourceId === holding.id;
    const saleLimit = transfer
      ? outgoing
        ? transfer.sourceDisposalCount
        : transfer.destinationDisposalCount
      : sales.length;
    if (saleLimit < saleIndex || saleLimit > sales.length)
      return transferFail("order", "The transfer must follow its confirmed disposal history.");
    while (saleIndex < saleLimit) {
      const recorded = sales[saleIndex]!;
      if (asOf !== undefined && recorded.disposedOn > asOf) break;
      if (!quantityComplete) return incompleteUnits();
      if (ids.has(recorded.id)) return fail("duplicate", "A disposal ID can only be used once.");
      const plan = allocate(position, holding.id, recorded, previousDate);
      if (!plan.ok) return plan;
      if (!matchesAllocation(recorded, plan.value))
        return fail("allocation", "Confirmed proceeds or allocations do not match FIFO evidence.");
      saleIndex++;
      ids.add(recorded.id);
      latestDisposalDate = previousDate = recorded.disposedOn;
      if (recorded.realizedGainMinor === undefined) unknownCount++;
      else realized += BigInt(recorded.realizedGainMinor);
      if (realized > maxMoney || realized < -maxMoney)
        return fail("overflow", "The realized return total is too large.");
    }
    if (!transfer || (asOf !== undefined && transfer.transferredOn > asOf)) break;
    if (
      !validTransferEvidence(transfer) ||
      (!outgoing && transfer.destinationId !== holding.id) ||
      transferIds.has(transfer.id) ||
      (previousDate !== undefined && transfer.transferredOn < previousDate)
    )
      return transferFail("history", "The holding has invalid transfer evidence or chronology.");
    if (
      !outgoing &&
      transfer.destinationStartsEmpty &&
      (transferIds.size > 0 ||
        saleIndex > 0 ||
        (holding.acquisition?.lots ?? []).some(
          ({ acquiredOn }) => acquiredOn <= transfer.transferredOn,
        ))
    )
      return transferFail("empty", "The destination already has acquisition or movement history.");

    if (outgoing) {
      if (!quantityComplete) return incompleteUnits();
      const expected = allocateLots(position, transfer.quantity, transfer.transferredOn);
      if (
        !expected ||
        expected.length !== transfer.allocations.length ||
        !transfer.allocations.every((row, index) => sameTransferAllocation(row, expected[index]!))
      )
        return transferFail(
          "allocation",
          "Confirmed transfer allocations do not match FIFO evidence.",
        );
    } else {
      const received = receiveLots(position, transfer);
      if (!received.ok) return received;
    }
    transferIds.add(transfer.id);
    latestTransferDate = previousDate = transfer.transferredOn;
  }

  return ok({
    position,
    ids,
    previousDate,
    latestDisposalDate,
    latestTransferDate,
    realized,
    unknownCount,
  });
}

export function validateInvestmentDisposals(holding: HoldingHistory) {
  if (!holding.disposals?.length && !holding.transfers?.length) return ok(undefined);
  if (holding.deletedAt !== undefined)
    return fail("holding", "A holding with confirmed disposals or transfers cannot be deleted.");
  return replay(holding, undefined, true);
}

export function compatibleTransferHoldings(source: Investment, destination: Investment): boolean {
  const isin = source.isin && normalizeIsin(source.isin);
  return Boolean(
    source.id !== destination.id &&
    source.deletedAt === undefined &&
    destination.deletedAt === undefined &&
    (!source.accountId || source.accountId !== destination.accountId) &&
    source.instrumentType === destination.instrumentType &&
    isin &&
    destination.isin &&
    isin === normalizeIsin(destination.isin),
  );
}

export function canConfirmEmptyTransferDestination(holding: Investment): boolean {
  return (
    !holding.acquisition?.quantityComplete &&
    !holding.acquisition?.lots.length &&
    !holding.disposals?.length &&
    !holding.transfers?.length &&
    !holding.distributions?.length &&
    !holding.isRecurring &&
    !holding.linkedTransactionId &&
    holding.amountMinor === 0 &&
    holding.priorAmountMinor === 0 &&
    !holding.currentValueMinor &&
    !holding.valuations?.some(
      ({ confirmed, marketValueMinor }) => confirmed && marketValueMinor > 0,
    )
  );
}

export function transferSourceEvidence({
  id,
  sourceId,
  destinationId,
  transferredOn,
  quantity,
  sourceEvidence,
  destinationStartsEmpty,
}: InvestmentTransferEvidence): InvestmentTransferEvidence {
  return {
    id,
    sourceId,
    destinationId,
    transferredOn,
    quantity,
    ...(sourceEvidence === undefined ? {} : { sourceEvidence }),
    ...(destinationStartsEmpty ? { destinationStartsEmpty } : {}),
  };
}

export function previewInvestmentTransfer(
  source: Investment,
  destination: Investment,
  evidence: InvestmentTransferEvidence,
) {
  if (
    !compatibleTransferHoldings(source, destination) ||
    evidence.sourceId !== source.id ||
    evidence.destinationId !== destination.id ||
    !validTransferEvidence(evidence)
  )
    return transferFail(
      "target",
      "Choose a distinct holding with the same confirmed ISIN and enter valid units and date.",
    );
  if (
    [source, destination].some(({ transfers }) => transfers?.some(({ id }) => id === evidence.id))
  )
    return transferFail("duplicate", "This transfer ID is already in use.");
  let target = destination;
  if (evidence.destinationStartsEmpty) {
    if (!canConfirmEmptyTransferDestination(destination))
      return transferFail(
        "empty",
        "The destination already has investment exposure or confirmed units.",
      );
    target = {
      ...destination,
      acquisition: { lots: [], quantityComplete: true, costComplete: true },
    };
  }

  const from = replay(source);
  if (!from.ok) return from;
  const to = replay(target, undefined, true);
  if (!to.ok) return to;
  const { transferredOn } = evidence;
  if (
    (from.value.previousDate && transferredOn < from.value.previousDate) ||
    (to.value.previousDate && transferredOn < to.value.previousDate)
  )
    return transferFail(
      "backdated",
      "The transfer predates a confirmed sale or transfer on a linked holding.",
    );
  const allocations = allocateLots(from.value.position, evidence.quantity, transferredOn);
  if (!allocations)
    return transferFail(
      "insufficient",
      "The source has insufficient confirmed units on the transfer date.",
    );

  const transfer: InvestmentTransfer = {
    ...transferSourceEvidence(evidence),
    sourceDisposalCount: from.value.ids.size,
    destinationDisposalCount: to.value.ids.size,
    allocations,
  };
  const sourceAfter = { ...source, transfers: [...(source.transfers ?? []), transfer] };
  const destinationAfter = { ...target, transfers: [...(target.transfers ?? []), transfer] };
  const after = receiveLots(to.value.position, transfer);
  if (!after.ok) return after;
  const totals = positionTotals(to.value.position.lots);
  if (!totals.ok) return totals;
  return ok({ transfer, sourceAfter, destinationAfter });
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

function positionTotals(eligible: readonly AvailableLot[]) {
  let units = 0n;
  let knownCostMinor = 0n;
  let allKnown = true;
  for (const lot of eligible) {
    if (lot.units === 0n) continue;
    units += lot.units;
    const cost = transferAllocationCostMinor(lot);
    if (cost === undefined) allKnown = false;
    else knownCostMinor += BigInt(cost);
  }
  const quantity = normalizeInvestmentDecimal(investmentQuantityFromScale(units));
  if (!quantity.ok) return quantity;
  if (knownCostMinor > maxMoney) return fail("overflow", "The holding cost is too large.");
  return ok({
    quantity: quantity.value,
    remainingCostMinor: allKnown ? Number(knownCostMinor) : undefined,
  });
}

export function investmentPosition(holding: Investment, today: string) {
  const state = replay(holding, today);
  if (!state.ok) return state;
  const {
    position: { lots },
    ids,
    latestDisposalDate,
    latestTransferDate,
    realized,
    unknownCount,
  } = state.value;
  const eligible = lots.filter((lot) => lot.acquiredOn <= today);
  const totals = positionTotals(eligible);
  if (!totals.ok) return totals;
  return ok({
    ...totals.value,
    latestAcquisitionDate: eligible.at(-1)?.acquiredOn,
    latestDisposalDate,
    latestTransferDate,
    disposalCount: ids.size,
    unknownRealizedCount: unknownCount,
    knownRealizedGainMinor: Number(realized),
  });
}
