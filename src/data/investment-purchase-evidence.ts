import { normalizeInvestmentDecimal } from "@/domain/investment-decimal";
import type { Investment, InvestmentLot, UUID } from "@/domain/models/entities";
import { acquisitionCostMinor } from "@/domain/services/investment-lots";
import { err, ok, validationError } from "@/lib/result";
import { investmentAcquisitionSchema, investmentLotSchema } from "./investment-acquisition";

export type PurchaseInput = Omit<InvestmentLot, "purchase" | "quantity" | "unitPriceDecimal"> & {
  quantity: string;
  unitPriceDecimal: string;
  payment:
    | { kind: "historical" }
    | { kind: "funded"; accountId: UUID }
    | { kind: "linked"; transactionId: UUID };
};

export function prepareInvestmentPurchase(input: PurchaseInput) {
  const { payment, ...evidence } = input;
  const quantity = normalizeInvestmentDecimal(evidence.quantity);
  if (!quantity.ok) return quantity;
  const price = normalizeInvestmentDecimal(evidence.unitPriceDecimal);
  if (!price.ok) return price;
  const lot: InvestmentLot = {
    ...evidence,
    quantity: quantity.value,
    unitPriceDecimal: price.value,
    purchase:
      payment.kind === "historical"
        ? payment
        : {
            kind: payment.kind,
            transactionId: payment.kind === "funded" ? evidence.id : payment.transactionId,
          },
  };
  if (!investmentLotSchema.safeParse(lot).success || lot.quantity === "0") {
    return err(
      validationError(
        "investment.purchase-evidence",
        "Enter a valid date, positive units, price and charges.",
      ),
    );
  }
  const cost = acquisitionCostMinor(lot);
  return cost.ok ? ok({ lot, costMinor: cost.value }) : cost;
}

export function appendInvestmentPurchase(
  holding: Pick<Investment, "acquisition">,
  lot: InvestmentLot,
  costMinor: number | undefined,
) {
  const acquisition = {
    lots: [...(holding.acquisition?.lots ?? []), lot],
    quantityComplete: holding.acquisition?.quantityComplete ?? false,
    costComplete: holding.acquisition?.costComplete === true && costMinor !== undefined,
  };
  const valid = investmentAcquisitionSchema.safeParse(acquisition);
  return valid.success
    ? ok(acquisition)
    : err(
        validationError(
          "investment.purchase-acquisition",
          valid.error.issues[0]?.message ?? "Check the confirmed acquisition information.",
        ),
      );
}
