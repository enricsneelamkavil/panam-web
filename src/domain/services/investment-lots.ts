import { err, ok, validationError, type Result } from "@/lib/result";
import {
  acquisitionGrossMinor,
  addInvestmentQuantities,
  type UnitDecimal,
} from "../investment-decimal";
import type { InvestmentAcquisition, InvestmentLot } from "../models/entities";
import type { Paise } from "../money";

function addAcquisitionAmounts(left: Paise, right: Paise): Result<Paise> {
  const total = left + right;
  return Number.isSafeInteger(total)
    ? ok(total)
    : err(validationError("investment.cost-overflow", "Acquisition cost is too large."));
}

/** Sum confirmed direct charges, including any confirmed subset of an incomplete list. */
export function directAcquisitionChargesMinor(
  items: NonNullable<InvestmentLot["directCharges"]>["items"],
): Result<Paise> {
  let total = 0;
  for (const { amountMinor } of items) {
    if (!Number.isSafeInteger(amountMinor) || amountMinor < 0) {
      return err(
        validationError("investment.charge", "Use a nonnegative integer-paise charge amount."),
      );
    }
    const next = addAcquisitionAmounts(total, amountMinor);
    if (!next.ok) return next;
    total = next.value;
  }
  return ok(total);
}

/** Both purchases and disposals reconcile source gross against one exact product. */
export function reconcileInvestmentGrossMinor(
  reported: Paise | undefined,
  confirmed: Paise | undefined,
  calculated: Paise | undefined,
): Result<Paise | undefined> {
  if (reported !== undefined && (!Number.isSafeInteger(reported) || reported < 0)) {
    return err(
      validationError("investment.gross", "Use a nonnegative integer-paise gross amount."),
    );
  }
  if (calculated !== undefined) {
    if (reported !== undefined && reported !== calculated) {
      if (confirmed === reported || confirmed === calculated) return ok(confirmed);
      return err(
        validationError(
          "investment.gross-mismatch",
          "Confirm either the source gross or the calculated gross.",
        ),
      );
    }
    if (confirmed === undefined) return ok(calculated);
  } else if (confirmed === undefined) {
    return ok(reported);
  }
  return err(
    validationError(
      "investment.gross-confirmation",
      "Gross confirmation requires differing reported and calculated amounts.",
    ),
  );
}

export function authoritativeAcquisitionGrossMinor(lot: InvestmentLot): Result<Paise | undefined> {
  const calculated =
    lot.quantity !== undefined && lot.unitPriceDecimal !== undefined
      ? acquisitionGrossMinor(lot.quantity, lot.unitPriceDecimal)
      : ok(undefined);
  if (!calculated.ok) return calculated;
  return reconcileInvestmentGrossMinor(
    lot.grossAmountMinor,
    lot.confirmedGrossAmountMinor,
    calculated.value,
  );
}

export function acquisitionCostMinor(lot: InvestmentLot): Result<Paise | undefined> {
  const gross = authoritativeAcquisitionGrossMinor(lot);
  if (!gross.ok) return gross;
  if (lot.directCharges === undefined) return ok(undefined);
  const charges = directAcquisitionChargesMinor(lot.directCharges.items);
  if (!charges.ok) return charges;
  if (gross.value === undefined) return ok(undefined);
  const total = addAcquisitionAmounts(gross.value, charges.value);
  if (!total.ok) return total;
  return lot.directCharges.complete ? total : ok(undefined);
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** FIFO order within one holding. Break same-date ties by immutable lot ID. */
export function acquisitionLotsInOrder(lots: readonly InvestmentLot[]): InvestmentLot[] {
  return [...lots].sort(
    (a, b) => compareText(a.acquiredOn, b.acquiredOn) || compareText(a.id, b.id),
  );
}

type HoldingTotal<T> = { status: "unknown" } | { status: "partial" | "complete"; known: T };

type AcquisitionTotals = {
  quantity: HoldingTotal<UnitDecimal>;
  costBasisMinor: HoldingTotal<Paise>;
};

function holdingTotal<T>(complete: boolean, knownCount: number, known: T): HoldingTotal<T> {
  if (complete) return { status: "complete", known };
  return knownCount === 0 ? { status: "unknown" } : { status: "partial", known };
}

/** Derive totals only from confirmed lots. Completeness is explicit and independent per measure. */
export function summarizeInvestmentAcquisition(
  acquisition?: InvestmentAcquisition,
): Result<AcquisitionTotals> {
  let quantity = "0";
  let costBasisMinor = 0;
  let quantitiesKnown = 0;
  let costsKnown = 0;
  const lotIds = new Set<string>();
  const paymentIds = new Set<string>();
  for (const lot of acquisition?.lots ?? []) {
    if (lotIds.has(lot.id)) {
      return err(
        validationError(
          "investment.lot-duplicate",
          "Each lot must have a unique ID within its holding.",
        ),
      );
    }
    lotIds.add(lot.id);
    if (lot.quantity !== undefined) {
      const next = addInvestmentQuantities(quantity, lot.quantity);
      if (!next.ok) return next;
      if (next.value === quantity) {
        return err(
          validationError(
            "investment.lot-quantity",
            "An acquisition lot must have positive units.",
          ),
        );
      }
      quantity = next.value;
      quantitiesKnown++;
    }
    const cost = acquisitionCostMinor(lot);
    if (!cost.ok) return cost;
    if (lot.purchase) {
      if (lot.quantity === undefined || lot.unitPriceDecimal === undefined) {
        return err(
          validationError("investment.purchase-evidence", "Enter confirmed units and unit price."),
        );
      }
      if (lot.purchase.kind !== "historical") {
        if (cost.value === undefined || cost.value <= 0) {
          return err(
            validationError(
              "investment.purchase-cost",
              "A funded or linked purchase requires a positive total and confirmed charges.",
            ),
          );
        }
        if (paymentIds.has(lot.purchase.transactionId)) {
          return err(
            validationError(
              "investment.purchase-link",
              "This payment already belongs to a purchase.",
            ),
          );
        }
        paymentIds.add(lot.purchase.transactionId);
      }
    }
    if (cost.value !== undefined) {
      const next = addAcquisitionAmounts(costBasisMinor, cost.value);
      if (!next.ok) return next;
      costBasisMinor = next.value;
      costsKnown++;
    }
  }
  if (
    (acquisition?.quantityComplete && quantitiesKnown !== acquisition.lots.length) ||
    (acquisition?.costComplete && costsKnown !== acquisition.lots.length)
  ) {
    return err(
      validationError(
        "investment.incomplete-lots",
        "Some lots lack the confirmed facts needed for a complete total.",
      ),
    );
  }
  return ok({
    quantity: holdingTotal(acquisition?.quantityComplete === true, quantitiesKnown, quantity),
    costBasisMinor: holdingTotal(acquisition?.costComplete === true, costsKnown, costBasisMinor),
  });
}
