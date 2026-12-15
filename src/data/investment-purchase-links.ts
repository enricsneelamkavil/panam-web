import { startOfLocalDayInstant } from "@/domain/dates";
import type { Investment, InvestmentLot, Transaction } from "@/domain/models/entities";
import { acquisitionCostMinor } from "@/domain/services/investment-lots";
import { investedValueMinor } from "@/domain/services/investment";
import type { BackupEntities } from "./backup/v2";
import { sortedStringify } from "./backup/json";

export type PurchaseLinkRows = Pick<
  BackupEntities,
  | "investments"
  | "investmentOccurrences"
  | "transactions"
  | "recurringOccurrences"
  | "emiInstallments"
  | "loanInstallments"
  | "cardPayments"
  | "lendingEntries"
  | "splitAllocations"
>;

export function isInvestmentPurchaseDebit(transaction: Transaction): boolean {
  return (
    transaction.deletedAt === undefined &&
    transaction.type === "expense" &&
    transaction.accountId !== undefined &&
    transaction.amountMinor > 0 &&
    !transaction.isSplit &&
    !transaction.paidByPersonId &&
    !transaction.toAccountId &&
    !transaction.isLendingRepayment &&
    !transaction.isCardPaymentSettlement &&
    !transaction.refundedTransactionId &&
    !transaction.additionalPaymentMethods?.length
  );
}

/** Imported purchases require an exact booked debit on the stated trade date. */
export function compatibleDematPurchaseDebit(
  transaction: Transaction,
  costMinor: number,
  acquiredOn: string,
): boolean {
  return (
    isInvestmentPurchaseDebit(transaction) &&
    !transaction.investmentPurchase &&
    !transaction.investmentDistribution &&
    !transaction.investmentDisposal &&
    transaction.amountMinor === costMinor &&
    transaction.localDate === acquiredOn
  );
}

export function lotPaymentId(lot: InvestmentLot): string | undefined {
  return lot.purchase?.kind === "funded" || lot.purchase?.kind === "linked"
    ? lot.purchase.transactionId
    : undefined;
}

/** Validate new purchase relationships in a backup or an owner-scoped ledger. */
export function investmentPurchaseLinksError(rows: PurchaseLinkRows): string | undefined {
  const claims = new Map<string, Array<{ holdingId?: string; amountMinor?: number }>>();
  function claim(
    id: string | undefined,
    reference: { holdingId?: string; amountMinor?: number } = {},
  ) {
    if (!id) return;
    const previous = claims.get(id) ?? [];
    previous.push(reference);
    claims.set(id, previous);
  }
  for (const holding of rows.investments) {
    claim(
      holding.linkedTransactionId,
      !holding.isRecurring && holding.deletedAt === undefined
        ? { holdingId: holding.id, amountMinor: holding.amountMinor }
        : {},
    );
  }
  for (const occurrence of rows.investmentOccurrences) {
    claim(
      occurrence.linkedTransactionId,
      occurrence.isContributed && occurrence.parentId && occurrence.deletedAt === undefined
        ? {
            holdingId: occurrence.parentId,
            amountMinor: occurrence.actualAmountMinor ?? occurrence.expectedAmountMinor,
          }
        : {},
    );
  }
  for (const row of [
    ...rows.recurringOccurrences,
    ...rows.emiInstallments,
    ...rows.loanInstallments,
  ]) {
    claim(row.linkedTransactionId);
  }
  for (const row of rows.cardPayments) {
    claim(row.cardTransactionId);
    claim(row.sourceTransactionId);
    claim(row.feeTransactionId);
  }
  for (const row of rows.lendingEntries) {
    claim(row.linkedTransactionId);
    claim(row.sourceTransactionId);
  }
  for (const row of rows.splitAllocations) claim(row.transactionId);

  const transactions = new Map(rows.transactions.map((tx) => [tx.id, tx]));
  const linked = new Set<string>();
  for (const holding of rows.investments) {
    let funded = false;
    for (const lot of holding.acquisition?.lots ?? []) {
      const id = lotPaymentId(lot);
      if (!id) continue;
      const tx = transactions.get(id);
      const cost = acquisitionCostMinor(lot);
      if (
        holding.deletedAt !== undefined ||
        linked.has(id) ||
        !tx ||
        !isInvestmentPurchaseDebit(tx) ||
        !cost.ok ||
        tx.amountMinor !== cost.value
      ) {
        return "Purchase payment must be a unique recorded debit for the confirmed acquisition cost.";
      }
      const provenance = claims.get(id) ?? [];
      if (lot.purchase?.kind === "funded") {
        funded = true;
        if (
          tx.investmentPurchase?.investmentId !== holding.id ||
          tx.investmentPurchase.lotId !== lot.id ||
          tx.id !== lot.id ||
          tx.localDate !== lot.acquiredOn ||
          tx.occurredAt !== startOfLocalDayInstant(lot.acquiredOn) ||
          provenance.length !== 0
        ) {
          return "The funded purchase debit does not match its holding and lot.";
        }
      } else if (
        tx.investmentPurchase ||
        provenance.length !== 1 ||
        provenance[0]?.holdingId !== holding.id ||
        provenance[0]?.amountMinor !== tx.amountMinor
      ) {
        return "Select a recorded payment that belongs solely to this holding.";
      }
      linked.add(id);
    }
    if (
      funded &&
      !Number.isSafeInteger(
        investedValueMinor(
          holding,
          rows.investmentOccurrences.filter(({ parentId }) => parentId === holding.id),
        ),
      )
    ) {
      return "The total invested amount is too large.";
    }
  }
  if (rows.transactions.some((tx) => tx.investmentPurchase && !linked.has(tx.id))) {
    return "A funded purchase debit requires a matching acquisition lot.";
  }
  return undefined;
}

/** Financial fields of a purchase-linked debit cannot be changed by ordinary transaction editing. */
export function samePurchaseDebit(before: Transaction, after: Transaction): boolean {
  return (
    isInvestmentPurchaseDebit(after) &&
    before.amountMinor === after.amountMinor &&
    before.accountId === after.accountId &&
    before.localDate === after.localDate &&
    before.occurredAt === after.occurredAt &&
    before.investmentPurchase?.lotId === after.investmentPurchase?.lotId &&
    before.investmentPurchase?.investmentId === after.investmentPurchase?.investmentId
  );
}

/** A normal edit cannot move or replace established purchase evidence. */
export function preservesPurchaseEvidence(before: Investment, after: Investment | null): boolean {
  const updated = new Map(after?.acquisition?.lots.map((lot) => [lot.id, lot]));
  return (before.acquisition?.lots ?? []).every((lot) => {
    if (!lot.purchase || (!after && !lotPaymentId(lot))) return true;
    if (
      !after ||
      before.accountId !== after.accountId ||
      sortedStringify(updated.get(lot.id)) !== sortedStringify(lot)
    ) {
      return false;
    }
    const holdingPayment =
      lot.purchase.kind === "linked" && before.linkedTransactionId === lot.purchase.transactionId;
    return (
      !holdingPayment ||
      (after.linkedTransactionId === before.linkedTransactionId &&
        after.amountMinor === before.amountMinor &&
        !after.isRecurring)
    );
  });
}
