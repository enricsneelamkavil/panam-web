/** Confirmed import -> existing transaction + events; no silent partial candidate. */
import { startOfLocalDayInstant } from "@/domain/dates";
import type { Transaction, TransactionType, UUID } from "@/domain/models/entities";
import type { ImportCandidate } from "@/domain/models/supporting";
import { parseSmartSuggestion } from "@/domain/import/transactionParser";

import { importCandidatesRepository } from "./import-candidates";
import { runUnitOfWork } from "./unit-of-work";
import type { RepoContext } from "./run";

export type ConfirmedImportResult = { transaction: Transaction; candidateId: UUID };

export async function applyConfirmedCandidate(
  ctx: RepoContext,
  candidate: ImportCandidate,
  patch: Partial<Transaction> = {},
): Promise<ConfirmedImportResult> {
  if (candidate.status !== "pending" && candidate.status !== "edited")
    throw new Error("Candidate is not pending review.");
  const suggestion = parseSmartSuggestion(candidate.payload);
  if (!suggestion) throw new Error("Candidate payload failed structured validation.");
  const amountMinor = patch.amountMinor ?? suggestion.amountMinor;
  const localDate = patch.localDate ?? suggestion.localDate;
  const accountId = patch.accountId ?? suggestion.accountId;
  const categoryId = patch.categoryId ?? suggestion.categoryId;
  const type = (patch.type ?? suggestion.type ?? "expense") as TransactionType;
  const note = patch.note ?? suggestion.note ?? "";
  const merchantName = patch.merchantName ?? suggestion.merchantName;
  const paymentMethod = patch.paymentMethod ?? suggestion.paymentMethod;
  const upiApp = patch.upiApp ?? suggestion.upiApp;
  const refundedTransactionId = patch.refundedTransactionId ?? suggestion.refundedTransactionId;
  if (amountMinor === undefined || !Number.isSafeInteger(amountMinor) || amountMinor <= 0)
    throw new Error("Candidate amount missing/invalid.");
  if (!localDate) throw new Error("Candidate date missing.");
  if (!accountId) throw new Error("Candidate account missing.");
  if (type !== "selfTransfer" && type !== "adjustment" && !categoryId)
    throw new Error("Candidate category missing.");
  return runUnitOfWork(ctx, async (uow) => {
    const transaction = await uow.transactions.create({
      amountMinor,
      type,
      localDate,
      occurredAt: startOfLocalDayInstant(localDate),
      note,
      ...(accountId ? { accountId } : {}),
      ...(categoryId ? { categoryId } : {}),
      ...(merchantName ? { merchantName } : {}),
      ...(paymentMethod ? { paymentMethod } : {}),
      ...(upiApp ? { upiApp } : {}),
      ...(refundedTransactionId ? { refundedTransactionId } : {}),
      isSplit: false,
      isLendingRepayment: false,
      isCardPaymentSettlement: false,
    });
    await uow.rebuildEvents();
    await importCandidatesRepository(uow.ctx).setStatus(candidate.id, "accepted");
    return { transaction, candidateId: candidate.id };
  });
}

export async function applyConfirmedCandidates(
  ctx: RepoContext,
  candidates: readonly ImportCandidate[],
  patchFor: (candidate: ImportCandidate) => Partial<Transaction> = () => ({}),
) {
  const applied: ConfirmedImportResult[] = [];
  const failed: { candidateId: UUID; message: string }[] = [];
  for (const candidate of candidates) {
    try {
      applied.push(await applyConfirmedCandidate(ctx, candidate, patchFor(candidate)));
    } catch (error) {
      failed.push({
        candidateId: candidate.id,
        message: error instanceof Error ? error.message : "import failed",
      });
    }
  }
  return { applied, failed };
}
