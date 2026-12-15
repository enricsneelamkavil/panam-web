import { startOfLocalDayInstant } from "@/domain/dates";
import type { InvestmentLot, UUID } from "@/domain/models/entities";
import { applyTransaction } from "@/domain/services/balance";
import { investedValueMinor } from "@/domain/services/investment";
import { err, ok, toAppError, validationError, type Result } from "@/lib/result";
import { sortedStringify } from "../backup/json";
import {
  investmentPurchaseLinksError,
  lotPaymentId,
  type PurchaseLinkRows,
} from "../investment-purchase-links";
import type { RepoContext } from "./run";
import { runUnitOfWork } from "./unit-of-work";

import {
  appendInvestmentPurchase,
  prepareInvestmentPurchase,
  type PurchaseInput as PurchaseEvidence,
} from "../investment-purchase-evidence";

export type PurchaseInput = PurchaseEvidence & { investmentId: UUID };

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
  const { investmentId, ...evidence } = input;
  const { payment } = evidence;
  const prepared = prepareInvestmentPurchase(evidence);
  if (!prepared.ok) return prepared;
  const { lot, costMinor } = prepared.value;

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
      const appended = appendInvestmentPurchase(holding, lot, costMinor);
      if (!appended.ok) return appended;
      const acquisition = appended.value;
      if (payment.kind === "funded") {
        const account = await uow.accounts.get(payment.accountId);
        if (!account || account.deletedAt !== undefined) {
          return err(
            validationError("investment.purchase-account", "Choose an available funding account."),
          );
        }
        const amountMinor = costMinor!;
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
