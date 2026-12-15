/** Confirmed import -> existing transaction + events; no silent partial candidate. */
import { addDays, startOfLocalDayInstant } from "@/domain/dates";
import type { Transaction, UUID } from "@/domain/models/entities";
import { isExpenseLike, isIncomeLike } from "@/domain/models/enums";
import type { ImportCandidate } from "@/domain/models/supporting";
import { DATE_TOLERANCE_DAYS, isStatementLineMatched } from "@/domain/import/statementReconciler";
import { parseSmartSuggestion } from "@/domain/import/transactionParser";

import { approvedTransactionId, importCandidatesRepository } from "./import-candidates";
import { runUnitOfWork } from "./unit-of-work";
import type { RepoContext } from "./run";
import { isCloudDatabase } from "./sync-outbox";

export type ConfirmedImportResult = {
  transaction: Transaction;
  candidateId: UUID;
  alreadyImported: boolean;
};

export class PossibleStatementMatchError extends Error {
  constructor() {
    super("Possible match in the ledger. Review before importing as a separate transaction.");
  }
}

export async function applyConfirmedCandidate(
  ctx: RepoContext,
  { id: candidateId }: Pick<ImportCandidate, "id">,
  patch: Partial<Transaction> = {},
  { confirmSeparateStatementEntry = false } = {},
): Promise<ConfirmedImportResult> {
  return runUnitOfWork(ctx, async (uow) => {
    const repo = importCandidatesRepository(uow.ctx);
    const candidate = await repo.get(candidateId);
    if (!candidate) throw new Error("Candidate no longer exists.");
    if (candidate.status === "accepted") {
      const transactionId = approvedTransactionId(candidate);
      if (!transactionId) throw new Error("Candidate was already accepted.");
      const transaction = await uow.transactions.get(transactionId);
      if (!transaction)
        throw new Error("Candidate was already imported and its transaction was removed.");
      return { transaction, candidateId, alreadyImported: true };
    }
    if (candidate.status !== "pending" && candidate.status !== "edited")
      throw new Error("Candidate is not pending review.");

    const suggestion = parseSmartSuggestion(candidate.payload);
    if (!suggestion) throw new Error("Candidate payload failed structured validation.");
    const amountMinor = patch.amountMinor ?? suggestion.amountMinor;
    const localDate = patch.localDate ?? suggestion.localDate;
    const batch = await repo.getBatch(candidate.batchId);
    if (!batch) throw new Error("Candidate source is unavailable.");
    if (batch.kind === "statement" && isCloudDatabase(ctx.db))
      throw new Error("Approve cloud statement entries in authenticated review.");
    if (suggestion.sectionId && !suggestion.sectionTargetAccountId)
      throw new Error(
        "Prepare this statement section again with an explicitly selected target account.",
      );
    const sectionTarget = suggestion.sectionTargetAccountId;
    const type = patch.type ?? suggestion.type ?? "expense";
    if (sectionTarget) {
      if (
        batch?.kind !== "statement" ||
        !suggestion.sectionId ||
        suggestion.accountId !== sectionTarget ||
        (patch.accountId != null && patch.accountId !== sectionTarget)
      )
        throw new Error("This entry belongs to a different statement section or target account.");
      if (
        (patch.amountMinor !== undefined && patch.amountMinor !== suggestion.amountMinor) ||
        (patch.localDate !== undefined && patch.localDate !== suggestion.localDate)
      )
        throw new Error("Review the original amount and date for this statement row.");
      if (
        (!isIncomeLike(type) && !isExpenseLike(type)) ||
        (suggestion.type && isIncomeLike(type) !== isIncomeLike(suggestion.type))
      )
        throw new Error("Confirm a transaction type that matches the statement direction.");
      const account = await uow.accounts.get(sectionTarget);
      if (
        !account ||
        account.deletedAt != null ||
        (account.type !== "bank" && account.type !== "creditCard") ||
        (suggestion.sectionInstrument && account.type !== suggestion.sectionInstrument)
      )
        throw new Error("Choose an existing account compatible with this section.");
    }
    const accountId = sectionTarget ?? patch.accountId ?? suggestion.accountId;
    const categoryId = patch.categoryId ?? suggestion.categoryId;
    const note = patch.note ?? suggestion.note ?? "";
    const merchantName = patch.merchantName ?? suggestion.merchantName;
    const paymentMethod = patch.paymentMethod ?? suggestion.paymentMethod;
    const upiApp = patch.upiApp ?? suggestion.upiApp;
    const refundedTransactionId = patch.refundedTransactionId ?? suggestion.refundedTransactionId;
    if (amountMinor === undefined || !Number.isSafeInteger(amountMinor) || amountMinor <= 0)
      throw new Error("Candidate amount missing/invalid.");
    if (!localDate) throw new Error("Candidate date missing.");
    if (!accountId) throw new Error("Candidate account missing.");

    if (!confirmSeparateStatementEntry && batch?.kind === "statement") {
      const historical = suggestion.legacyStatementFingerprint;
      if (
        historical &&
        (await repo.listByFingerprintPrefix(historical)).some(
          (row) => row.fingerprint === historical && row.status === "accepted",
        )
      )
        throw new PossibleStatementMatchError();
      const nearby = await uow.transactions.listByDateRange(
        addDays(localDate, -DATE_TOLERANCE_DAYS),
        addDays(localDate, DATE_TOLERANCE_DAYS + 1),
      );
      if (
        isStatementLineMatched(
          {
            amountMinor,
            isCredit: isIncomeLike(type),
            localDate,
            description: merchantName ?? note,
          },
          nearby.filter((row) => row.accountId === accountId),
          [],
        )
      )
        throw new PossibleStatementMatchError();
    }

    if (type !== "selfTransfer" && type !== "adjustment" && !categoryId)
      throw new Error("Candidate category missing.");
    const transaction = await uow.transactions.create({
      amountMinor,
      type,
      localDate,
      occurredAt: startOfLocalDayInstant(localDate),
      note,
      accountId,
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
    await repo.recordApproval(candidateId, transaction.id);
    return { transaction, candidateId, alreadyImported: false };
  });
}

export async function applyConfirmedCandidates(
  ctx: RepoContext,
  candidates: readonly ImportCandidate[],
  patchFor: (candidate: ImportCandidate) => Partial<Transaction> = () => ({}),
) {
  const applied: ConfirmedImportResult[] = [];
  const failed: { candidateId: UUID; message: string; possibleStatementMatch: boolean }[] = [];
  const seen = new Set<UUID>();
  for (const candidate of candidates) {
    if (seen.has(candidate.id)) continue;
    seen.add(candidate.id);
    try {
      applied.push(await applyConfirmedCandidate(ctx, candidate, patchFor(candidate)));
    } catch (error) {
      failed.push({
        candidateId: candidate.id,
        message: error instanceof Error ? error.message : "import failed",
        possibleStatementMatch: error instanceof PossibleStatementMatchError,
      });
    }
  }
  return { applied, failed };
}
