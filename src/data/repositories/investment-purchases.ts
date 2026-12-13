import { startOfLocalDayInstant } from "@/domain/dates";
import { normalizeInvestmentDecimal } from "@/domain/investment-decimal";
import type { InvestmentLot, UUID } from "@/domain/models/entities";
import { applyTransaction } from "@/domain/services/balance";
import { acquisitionCostMinor } from "@/domain/services/investment-lots";
import { investedValueMinor } from "@/domain/services/investment";
import { err, ok, toAppError, validationError, type Result } from "@/lib/result";
import { sortedStringify } from "../backup/json";
import { investmentAcquisitionSchema, investmentLotSchema } from "../investment-acquisition";
import {
  investmentPurchaseLinksError,
  lotPaymentId,
  type PurchaseLinkRows,
} from "../investment-purchase-links";
import type { RepoContext } from "./run";
import { runUnitOfWork } from "./unit-of-work";

export type PurchaseInput = Omit<InvestmentLot, "purchase" | "quantity" | "unitPriceDecimal"> & {
  investmentId: UUID;
  quantity: string;
  unitPriceDecimal: string;
  payment:
    | { kind: "historical" }
    | { kind: "funded"; accountId: UUID }
    | { kind: "linked"; transactionId: UUID };
};

async function readPurchaseLinkRows(db: RepoContext["db"]): Promise<PurchaseLinkRows> {
  const investments = await db.investments.toArray();
  const paymentIds = new Set<string>();
  for (const holding of investments) {
    for (const lot of holding.acquisition?.lots ?? []) {
      const id = lotPaymentId(lot);
      if (id) paymentIds.add(id);
    }
  }
  const [
    payments,
    investmentOccurrences,
    recurringOccurrences,
    emiInstallments,
    loanInstallments,
    cardPayments,
    lendingEntries,
    splitAllocations,
  ] = await Promise.all([
    db.transactions.bulkGet([...paymentIds]),
    db.investmentOccurrences.toArray(),
    db.recurringOccurrences.toArray(),
    db.emiInstallments.toArray(),
    db.loanInstallments.toArray(),
    db.cardPayments.toArray(),
    db.lendingEntries.toArray(),
    db.splitAllocations.toArray(),
  ]);
  const transactions = payments.filter((payment) => payment !== undefined);
  return {
    investments,
    transactions,
    investmentOccurrences,
    recurringOccurrences,
    emiInstallments,
    loanInstallments,
    cardPayments,
    lendingEntries,
    splitAllocations,
  };
}

export async function recordInvestmentPurchase(
  ctx: RepoContext,
  input: PurchaseInput,
): Promise<Result<InvestmentLot>> {
  const { investmentId, payment, ...evidence } = input;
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
  if (!cost.ok) return cost;

  try {
    return await runUnitOfWork(ctx, async (uow) => {
      const holding = await uow.investments.get(investmentId);
      if (!holding || holding.deletedAt !== undefined) {
        return err(validationError("investment.purchase-holding", "Investment not found."));
      }
      const existing = holding.acquisition?.lots.find(({ id }) => id === lot.id);
      if (existing) {
        const sameAccount =
          payment.kind !== "funded" ||
          (await uow.transactions.get(lot.id))?.accountId === payment.accountId;
        return sameAccount && sortedStringify(existing) === sortedStringify(lot)
          ? ok(existing)
          : err(
              validationError("investment.purchase-replay", "This purchase ID is already in use."),
            );
      }
      const acquisition = {
        lots: [...(holding.acquisition?.lots ?? []), lot],
        quantityComplete: holding.acquisition?.quantityComplete ?? false,
        costComplete: holding.acquisition?.costComplete === true && cost.value !== undefined,
      };
      const valid = investmentAcquisitionSchema.safeParse(acquisition);
      if (!valid.success) {
        return err(
          validationError(
            "investment.purchase-acquisition",
            valid.error.issues[0]?.message ?? "Check the confirmed acquisition information.",
          ),
        );
      }
      if (payment.kind === "funded") {
        const account = await uow.accounts.get(payment.accountId);
        if (!account || account.deletedAt !== undefined) {
          return err(
            validationError("investment.purchase-account", "Choose an available funding account."),
          );
        }
        const amountMinor = cost.value!;
        const balance = applyTransaction(account, amountMinor, "expense").balanceMinor;
        const invested = investedValueMinor(
          { ...holding, acquisition },
          await uow.investmentOccurrences.listByParent(holding.id),
        );
        if (!Number.isSafeInteger(balance) || !Number.isSafeInteger(invested)) {
          return err(
            validationError(
              "investment.purchase-overflow",
              "The resulting balance or invested amount is too large.",
            ),
          );
        }
        await uow.transactions.create(
          {
            amountMinor,
            accountId: account.id,
            localDate: lot.acquiredOn,
            occurredAt: startOfLocalDayInstant(lot.acquiredOn),
            note: holding.name,
            type: "expense",
            isSplit: false,
            isLendingRepayment: false,
            isCardPaymentSettlement: false,
            investmentPurchase: { investmentId, lotId: lot.id },
          },
          lot.id,
        );
      }
      await uow.investments.update(holding.id, { acquisition });
      if (payment.kind !== "historical") {
        const error = investmentPurchaseLinksError(await readPurchaseLinkRows(uow.ctx.db));
        if (error) throw validationError("investment.purchase-link", error);
      }
      return ok(lot);
    });
  } catch (error) {
    return err(
      toAppError(error, {
        kind: "storage",
        code: "investment.purchase-save",
        message: "The purchase could not be recorded.",
      }),
    );
  }
}
