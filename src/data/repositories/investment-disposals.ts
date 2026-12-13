import { toLocalDate } from "@/domain/dates";
import { normalizeInvestmentDecimal } from "@/domain/investment-decimal";
import type { DisposalEvidence, InvestmentDisposal, InvestmentLot } from "@/domain/models/entities";
import { disposalSourceEvidence } from "@/domain/services/investment-disposals";
import { err, ok, toAppError, validationError, type Result } from "@/lib/result";
import { sortedStringify } from "../backup/json";
import {
  disposalEvidenceSchema,
  investmentDisposalLinksError,
  type DisposalLinkRows,
} from "../investment-disposals";
import type { RepoContext } from "./run";
import { runUnitOfWork } from "./unit-of-work";

export type DisposalInput = Omit<DisposalEvidence, "proceeds"> & {
  proceeds: DisposalEvidence["proceeds"] | { kind: "funded"; accountId: string };
};

export function normalizeDisposalEvidence(input: DisposalInput): Result<DisposalEvidence> {
  const quantity = normalizeInvestmentDecimal(input.quantity);
  if (!quantity.ok) return quantity;
  const price =
    input.unitPriceDecimal === undefined
      ? ok(undefined)
      : normalizeInvestmentDecimal(input.unitPriceDecimal);
  if (!price.ok) return price;
  const evidence = disposalEvidenceSchema.safeParse({
    ...input,
    quantity: quantity.value,
    ...(price.value === undefined ? {} : { unitPriceDecimal: price.value }),
    proceeds:
      input.proceeds.kind === "funded" && !("transactionId" in input.proceeds)
        ? { ...input.proceeds, transactionId: input.id }
        : input.proceeds,
  });
  return evidence.success
    ? ok(evidence.data)
    : err(
        validationError(
          "investment.disposal-evidence",
          "Enter a valid sale date, positive units and complete charge details.",
        ),
      );
}

async function readDisposalLinks(db: RepoContext["db"]): Promise<DisposalLinkRows> {
  const [
    accounts,
    investments,
    transactions,
    investmentOccurrences,
    recurringOccurrences,
    emiInstallments,
    loanInstallments,
    cardPayments,
    lendingEntries,
    splitAllocations,
  ] = await Promise.all([
    db.accounts.toArray(),
    db.investments.toArray(),
    db.transactions.toArray(),
    db.investmentOccurrences.toArray(),
    db.recurringOccurrences.toArray(),
    db.emiInstallments.toArray(),
    db.loanInstallments.toArray(),
    db.cardPayments.toArray(),
    db.lendingEntries.toArray(),
    db.splitAllocations.toArray(),
  ]);
  return {
    accounts,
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

export async function recordInvestmentDisposal(
  ctx: RepoContext,
  input: DisposalInput,
  confirmedPreview?: InvestmentDisposal,
): Promise<Result<InvestmentDisposal>> {
  const normalized = normalizeDisposalEvidence(input);
  if (!normalized.ok) return normalized;
  const evidence = normalized.value;
  if (evidence.disposedOn > toLocalDate(ctx.now())) {
    return err(
      validationError("investment.disposal-future", "Enter a sale date on or before today."),
    );
  }
  try {
    return await runUnitOfWork(ctx, async (uow) => {
      const holdings = await uow.investments.list();
      const holding = holdings.find(({ id }) => id === evidence.investmentId);
      if (!holding || holding.deletedAt !== undefined)
        throw validationError("investment.disposal-holding", "Investment not found.");
      const existing = holdings
        .flatMap(({ disposals }) => disposals ?? [])
        .find(({ id }) => id === evidence.id);
      if (existing) {
        if (sortedStringify(disposalSourceEvidence(existing)) === sortedStringify(evidence))
          return ok(existing);
        throw validationError("investment.disposal-replay", "This disposal ID is already in use.");
      }
      const disposal = await uow.investments.appendDisposal(evidence);
      if (confirmedPreview && sortedStringify(disposal) !== sortedStringify(confirmedPreview)) {
        throw validationError(
          "investment.disposal-preview",
          "The holding changed. Review the updated sale preview.",
        );
      }
      await uow.transactions.applyDisposalProceeds(disposal, holding.name);
      const error = investmentDisposalLinksError(await readDisposalLinks(ctx.db));
      if (error) throw validationError("investment.disposal-link", error);
      return ok(disposal);
    });
  } catch (error) {
    return err(
      toAppError(error, {
        kind: "storage",
        code: "investment.disposal-save",
        message: "The disposal could not be recorded.",
      }),
    );
  }
}

/** Preserve the M2 completeness attestation after the owner reviews the recorded lots. */
export async function confirmInvestmentUnits(
  ctx: RepoContext,
  investmentId: string,
  reviewedLots: readonly InvestmentLot[],
): Promise<Result<void>> {
  try {
    return await runUnitOfWork(ctx, async (uow) => {
      const holding = await uow.investments.get(investmentId);
      const acquisition = holding?.acquisition;
      if (
        !holding ||
        holding.deletedAt !== undefined ||
        !acquisition?.lots.length ||
        acquisition.lots.some(({ quantity }) => quantity === undefined)
      ) {
        return err(
          validationError(
            "investment.units-incomplete",
            "Every recorded acquisition must have confirmed units.",
          ),
        );
      }
      if (sortedStringify(reviewedLots) !== sortedStringify(acquisition.lots))
        return err(
          validationError(
            "investment.units-review",
            "The acquisition history changed. Review the latest lots.",
          ),
        );
      if (!acquisition.quantityComplete)
        await uow.investments.update(investmentId, {
          acquisition: { ...acquisition, quantityComplete: true },
        });
      return ok(undefined);
    });
  } catch (error) {
    return err(
      toAppError(error, {
        kind: "storage",
        code: "investment.units-save",
        message: "The acquisition quantity could not be confirmed.",
      }),
    );
  }
}
