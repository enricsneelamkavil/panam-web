import { z } from "zod";
import type { Account, Investment, Transaction } from "@/domain/models/entities";
import { startOfLocalDayInstant, toLocalDate } from "@/domain/dates";
import type { BackupEntities } from "./backup/v2";
import { sortedStringify } from "./backup/json";
import {
  investmentChargeSchema,
  investmentDecimalSchema,
  investmentEvidenceDateSchema,
  investmentPaiseSchema,
} from "./investment-acquisition";
import { lotPaymentId, type PurchaseLinkRows } from "./investment-purchase-links";

const id = z
  .string()
  .min(1)
  .refine((value) => value.trim() === value);
const positiveQuantity = investmentDecimalSchema.refine((value) => value !== "0");

export const disposalEvidenceSchema = z.strictObject({
  id,
  investmentId: id,
  disposedOn: investmentEvidenceDateSchema,
  sourceEvidence: z.string().min(1).exactOptional(),
  quantity: positiveQuantity,
  unitPriceDecimal: investmentDecimalSchema.exactOptional(),
  grossAmountMinor: investmentPaiseSchema.exactOptional(),
  confirmedGrossAmountMinor: investmentPaiseSchema.exactOptional(),
  directCharges: z.array(investmentChargeSchema),
  proceeds: z.union([
    z.strictObject({ kind: z.literal("historical") }),
    z.strictObject({ kind: z.enum(["funded", "linked"]), accountId: id, transactionId: id }),
  ]),
});

export const investmentDisposalsSchema = z
  .array(
    disposalEvidenceSchema.extend({
      calculatedGrossMinor: investmentPaiseSchema.exactOptional(),
      authoritativeGrossMinor: investmentPaiseSchema,
      netProceedsMinor: investmentPaiseSchema,
      allocations: z
        .array(
          z.strictObject({
            lotId: z.string().min(1),
            quantity: positiveQuantity,
            costMinor: investmentPaiseSchema.exactOptional(),
          }),
        )
        .min(1),
      allocatedCostMinor: investmentPaiseSchema.exactOptional(),
      realizedGainMinor: z.number().int().exactOptional(),
    }),
  )
  .min(1);

export const disposalProvenanceSchema = z.strictObject({ investmentId: id, disposalId: id });

export type DisposalLinkRows = PurchaseLinkRows & Pick<BackupEntities, "accounts">;

export function eligibleProceedsAccount(account: Account | null | undefined): account is Account {
  return (
    account !== null &&
    account !== undefined &&
    account.deletedAt === undefined &&
    (account.type === "bank" || account.type === "cash" || account.type === "wallet")
  );
}

export function compatibleDisposalCredit(
  credit: Transaction | undefined,
  accountId: string,
  amountMinor: number,
  earliestDate: string,
): credit is Transaction {
  return (
    credit !== undefined &&
    credit.deletedAt === undefined &&
    credit.accountId === accountId &&
    credit.amountMinor === amountMinor &&
    amountMinor > 0 &&
    credit.type === "income" &&
    credit.localDate >= earliestDate &&
    toLocalDate(credit.occurredAt) === credit.localDate &&
    !credit.investmentPurchase &&
    !credit.paidByPersonId &&
    !credit.toAccountId &&
    !credit.isSplit &&
    credit.myPortionMinor === undefined &&
    !credit.isLendingRepayment &&
    !credit.isCardPaymentSettlement &&
    !credit.refundedTransactionId &&
    !credit.additionalPaymentMethods?.length
  );
}

export function otherDisposalCreditClaims(rows: DisposalLinkRows): Set<string> {
  const claims = new Set<string>();
  function add(...ids: (string | undefined)[]) {
    for (const id of ids) if (id !== undefined) claims.add(id);
  }
  for (const holding of rows.investments) {
    add(holding.linkedTransactionId);
    for (const lot of holding.acquisition?.lots ?? []) add(lotPaymentId(lot));
  }
  for (const rowsWithPayments of [
    rows.investmentOccurrences,
    rows.recurringOccurrences,
    rows.emiInstallments,
    rows.loanInstallments,
  ]) {
    for (const row of rowsWithPayments) add(row.linkedTransactionId);
  }
  for (const row of rows.lendingEntries) add(row.linkedTransactionId, row.sourceTransactionId);
  for (const row of rows.cardPayments) {
    add(row.cardTransactionId, row.sourceTransactionId, row.feeTransactionId);
  }
  for (const row of rows.splitAllocations) add(row.transactionId);
  for (const row of rows.transactions) add(row.refundedTransactionId);
  return claims;
}

/** Shared owner-ledger postimage validation for restore, command and sync. */
export function investmentDisposalLinksError(rows: DisposalLinkRows): string | undefined {
  const ids = new Set<string>();
  const linked = new Set<string>();
  const otherClaims = otherDisposalCreditClaims(rows);
  const transactions = new Map(rows.transactions.map((tx) => [tx.id, tx]));
  const accounts = new Map(rows.accounts.map((account) => [account.id, account]));
  for (const holding of rows.investments) {
    if (
      holding.disposals?.length &&
      holding.accountId &&
      (!accounts.has(holding.accountId) || accounts.get(holding.accountId)?.deletedAt !== undefined)
    )
      return "A disposal holding references an unavailable account.";
    for (const disposal of holding.disposals ?? []) {
      if (ids.has(disposal.id)) return "Each disposal ID must be unique in the workspace.";
      ids.add(disposal.id);
      const { proceeds } = disposal;
      if (proceeds.kind === "historical") continue;
      const { accountId, transactionId } = proceeds;
      const tx = transactions.get(transactionId);
      if (
        !eligibleProceedsAccount(accounts.get(accountId)) ||
        !compatibleDisposalCredit(tx, accountId, disposal.netProceedsMinor, disposal.disposedOn) ||
        tx.investmentDisposal?.investmentId !== holding.id ||
        tx.investmentDisposal.disposalId !== disposal.id ||
        linked.has(transactionId) ||
        otherClaims.has(transactionId)
      ) {
        return "The sale requires an eligible account and an exclusive matching proceeds credit.";
      }
      if (
        proceeds.kind === "funded" &&
        (transactionId !== disposal.id ||
          tx.occurredAt !== startOfLocalDayInstant(disposal.disposedOn))
      ) {
        return "The newly posted credit must use the disposal identity and date.";
      }
      linked.add(transactionId);
    }
  }
  if (rows.transactions.some((tx) => tx.investmentDisposal && !linked.has(tx.id)))
    return "A proceeds credit must reference its confirmed disposal.";
}

export function preservesDisposalEvidence(before: Investment, after: Investment | null): boolean {
  if (!before.disposals?.length) return true;
  if (
    !after ||
    after.deletedAt !== undefined ||
    after.accountId !== before.accountId ||
    after.instrumentType !== before.instrumentType ||
    (before.isin !== undefined && after.isin !== before.isin) ||
    (before.symbol !== undefined && after.symbol !== before.symbol)
  )
    return false;
  const originalLots = new Map(before.acquisition?.lots.map((lot) => [lot.id, lot]));
  const nextLots = new Map(after.acquisition?.lots.map((lot) => [lot.id, lot]));
  return before.disposals.every(
    (disposal, index) =>
      sortedStringify(disposal) === sortedStringify(after.disposals?.[index]) &&
      disposal.allocations.every(
        ({ lotId }) =>
          sortedStringify(originalLots.get(lotId)) === sortedStringify(nextLots.get(lotId)),
      ),
  );
}

/** Link an existing credit without modifying the booked payment details. */
export function sameOriginalCredit(before: Transaction, after: Transaction): boolean {
  const original = {
    ...before,
    updatedAt: undefined,
    investmentDisposal: undefined,
    additionalPaymentMethods: before.additionalPaymentMethods?.length
      ? before.additionalPaymentMethods
      : undefined,
  };
  const next = {
    ...after,
    updatedAt: undefined,
    investmentDisposal: undefined,
    additionalPaymentMethods: after.additionalPaymentMethods?.length
      ? after.additionalPaymentMethods
      : undefined,
  };
  return sortedStringify(original) === sortedStringify(next);
}

/** Ledger classification and identity survive ordinary note/category changes. */
export function preservesDisposalCredit(before: Transaction, after: Transaction): boolean {
  return (
    sortedStringify(before.investmentDisposal) === sortedStringify(after.investmentDisposal) &&
    sameOriginalCredit(
      { ...before, note: "", categoryId: "" },
      { ...after, note: "", categoryId: "" },
    )
  );
}
