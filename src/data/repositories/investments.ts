/**
 * Investments and investment occurrences — `03` §4, `09` §6.4/§8.1.
 *
 * Deleting an `Investment` cascade-deletes its `InvestmentOccurrence`s and
 * their events (`03` §4 row 5). Contribution rows keep their linked
 * transactions (`03` §4 does not cascade them).
 *
 * Only *contributed* occurrences project an event (D-01, `09` §8.1); the
 * projected date is `contributedDate ?? dueDate` per the domain projector.
 */

import type {
  Draft,
  EntityPatch,
  Investment,
  DisposalEvidence,
  InvestmentDisposal,
  InvestmentOccurrence,
  InvestmentTransfer,
  InvestmentTransferEvidence,
  UUID,
} from "@/domain/models/entities";
import {
  previewInvestmentDisposal,
  previewInvestmentTransfer,
  transferSourceEvidence,
  validateInvestmentDisposals,
} from "@/domain/services/investment-disposals";
import {
  previewInvestmentDistribution,
  replayDistributions,
} from "@/domain/services/investment-distributions";
import { investmentDisposalsSchema, preservesDisposalEvidence } from "../investment-disposals";
import {
  investmentDistributionsSchema,
  preservesDistributionEvidence,
} from "../investment-distributions";
import type { InvestmentDistribution } from "@/domain/models/entities";
import { projectInvestmentOccurrence } from "@/domain/events/projector";

import { investmentAcquisitionSchema } from "../investment-acquisition";
import { lotPaymentId, preservesPurchaseEvidence } from "../investment-purchase-links";
import { err, ok, toAppError, validationError, type Result } from "@/lib/result";
import { toLocalDate } from "@/domain/dates";
import { sortedStringify } from "../backup/json";
import {
  investmentTransferLinksError,
  investmentTransfersSchema,
  normalizeTransferEvidence,
  preservesTransferEvidence,
} from "../investment-transfers";
import type { RepoContext } from "./run";
import { touched, withIdentity, write } from "./run";
import { removeEventsFor, syncEvent } from "./events";

async function syncOccurrenceEvent(
  ctx: RepoContext,
  occurrence: InvestmentOccurrence,
): Promise<void> {
  const { db } = ctx;
  if (!occurrence.isContributed || !occurrence.parentId) {
    await removeEventsFor(ctx, [occurrence.id]);
    return;
  }
  const parent = await db.investments.get(occurrence.parentId);
  if (!parent) {
    await removeEventsFor(ctx, [occurrence.id]);
    return;
  }
  await syncEvent(ctx, projectInvestmentOccurrence(parent, occurrence));
}

export type InvestmentsRepository = {
  get(id: UUID): Promise<Investment | null>;
  list(): Promise<Investment[]>;
  create(draft: Draft<Investment>): Promise<Investment>;
  put(entity: Investment): Promise<void>;
  update(id: UUID, patch: EntityPatch<Investment>): Promise<Investment | null>;
  appendDisposal(evidence: DisposalEvidence): Promise<InvestmentDisposal>;
  recordTransfer(
    evidence: InvestmentTransferEvidence,
    preview: InvestmentTransfer,
  ): Promise<Result<InvestmentTransfer>>;
  appendDistribution(evidence: InvestmentDistribution): Promise<InvestmentDistribution>;
  remove(id: UUID): Promise<{ deleted: boolean; occurrencesRemoved: number }>;
};

export function investmentsRepository(ctx: RepoContext): InvestmentsRepository {
  const { db } = ctx;

  async function putInvestment(investment: Investment, movement?: "disposal" | "transfer") {
    if (investment.acquisition !== undefined) {
      investmentAcquisitionSchema.parse(investment.acquisition);
    }
    const previous = await db.investments.get(investment.id);
    if (
      investment.linkedTransactionId &&
      (await db.transactions.get(investment.linkedTransactionId))?.investmentDisposal
    ) {
      throw validationError(
        "investment.disposal-credit",
        "A disposal credit cannot be used as a contribution.",
      );
    }
    if (previous && !preservesPurchaseEvidence(previous, investment)) {
      throw validationError("investment.purchase-edit", "This change would alter a confirmed purchase or payment link.");
    }
    if (
      (previous && !preservesDisposalEvidence(previous, investment)) ||
      (movement !== "disposal" &&
        (investment.disposals?.length ?? 0) !== (previous?.disposals?.length ?? 0))
    ) {
      throw validationError(
        "investment.disposal-edit",
        "This change would alter confirmed disposal evidence.",
      );
    }
    if (
      previous &&
      !preservesDistributionEvidence(previous, investment)
    ) {
      throw validationError(
        "investment.distribution-edit",
        "This change would alter confirmed distribution evidence.",
      );
    }
    if (
      (previous && !preservesTransferEvidence(previous, investment)) ||
      (movement !== "transfer" &&
        (investment.transfers?.length ?? 0) !== (previous?.transfers?.length ?? 0))
    )
      throw validationError("investment.transfer-edit", "This change would alter confirmed transfer evidence.");
    if (investment.disposals !== undefined) investmentDisposalsSchema.parse(investment.disposals);
    if (investment.transfers !== undefined) investmentTransfersSchema.parse(investment.transfers);
    if (investment.disposals !== undefined || investment.transfers !== undefined) {
      const valid = validateInvestmentDisposals(investment);
      if (!valid.ok) throw valid.error;
    }
    if (investment.distributions !== undefined) {
      investmentDistributionsSchema.parse(investment.distributions);
      const valid = replayDistributions(investment);
      if (!valid.ok) throw valid.error;
    }
    await db.investments.put(investment);
  }

  return {
    async get(id) {
      return (await db.investments.get(id)) ?? null;
    },

    async list() {
      return db.investments.toArray();
    },

    async create(draft) {
      const investment = withIdentity<Investment>(ctx, draft);
      await write(ctx, () => putInvestment(investment));
      return investment;
    },

    async put(entity) {
      await write(ctx, () => putInvestment(entity));
    },

    async update(id, patch) {
      return write(ctx, async () => {
        const existing = await db.investments.get(id);
        if (!existing) return null;
        // `existing` is a complete entity; patch keys overwrite same-typed
        // values (undefined only for keys being explicitly cleared, which are
        // optional on Investment), so the merge is still a full Investment.
        const next = touched(ctx, { ...existing, ...patch, id } as Investment);
        if (next.acquisition === undefined) delete next.acquisition;
        await putInvestment(next);
        return next;
      });
    },

    async appendDisposal(evidence) {
      return write(ctx, async () => {
        const holding = await db.investments.get(evidence.investmentId);
        if (!holding || holding.deletedAt !== undefined)
          throw validationError("investment.disposal-holding", "Investment not found.");
        const result = previewInvestmentDisposal(holding, evidence);
        if (!result.ok) throw result.error;
        const disposals = [...(holding.disposals ?? []), result.value];
        await putInvestment(touched(ctx, { ...holding, disposals }), "disposal");
        return result.value;
      });
    },

    async recordTransfer(input, confirmedPreview) {
      const normalized = normalizeTransferEvidence(input);
      if (!normalized.ok) return normalized;
      const evidence = normalized.value;
      try {
        // One all-store UnitOfWork, including the paired sync outbox postimages.
        return await write(ctx, async () => {
          const holdings = await db.investments.toArray();
          const existing = holdings
            .flatMap(({ transfers }) => transfers ?? [])
            .find(({ id }) => id === evidence.id);
          if (existing) {
            if (
              sortedStringify(transferSourceEvidence(existing)) === sortedStringify(evidence) &&
              sortedStringify(existing) === sortedStringify(confirmedPreview)
            )
              return ok(existing);
            throw validationError("investment.transfer-replay", "This transfer ID is already in use.");
          }
          const source = holdings.find(({ id }) => id === evidence.sourceId);
          const destination = holdings.find(({ id }) => id === evidence.destinationId);
          if (!source || !destination || evidence.transferredOn > toLocalDate(ctx.now()))
            throw validationError(
              "investment.transfer-target",
              "Choose valid holdings and a transfer date on or before today.",
            );
          if (
            evidence.destinationStartsEmpty &&
            await db.investmentOccurrences
              .where("parentId")
              .equals(destination.id)
              .filter(({ isContributed }) => isContributed)
              .first()
          )
            throw validationError("investment.transfer-empty", "The destination has recorded contributions.");
          const result = previewInvestmentTransfer(source, destination, evidence);
          if (!result.ok) throw result.error;
          const { transfer, sourceAfter, destinationAfter } = result.value;
          if (sortedStringify(transfer) !== sortedStringify(confirmedPreview))
            throw validationError("investment.transfer-preview", "The holdings changed. Review the updated transfer preview.");
          const error = investmentTransferLinksError(
            holdings.map((holding) => {
              if (holding.id === source.id) return sourceAfter;
              if (holding.id === destination.id) return destinationAfter;
              return holding;
            }),
            await db.accounts.toArray(),
          );
          if (error) throw validationError("investment.transfer-link", error);
          await putInvestment(touched(ctx, sourceAfter), "transfer");
          await putInvestment(touched(ctx, destinationAfter), "transfer");
          return ok(transfer);
        });
      } catch (error) {
        return err(toAppError(error, {
          kind: "storage",
          code: "investment.transfer-save",
          message: "The transfer could not be recorded.",
        }));
      }
    },

    async appendDistribution(evidence) {
      return write(ctx, async () => {
        const holding = await db.investments.get(evidence.investmentId);
        if (!holding || holding.deletedAt !== undefined)
          throw validationError("investment.distribution-holding", "Investment not found.");
        const result = previewInvestmentDistribution(holding, evidence);
        if (!result.ok) throw result.error;
        const distributions = [...(holding.distributions ?? []), result.value];
        await putInvestment(touched(ctx, { ...holding, distributions }));
        return result.value;
      });
    },

    async remove(id) {
      return write(ctx, async () => {
        const investment = await db.investments.get(id);
        if (!investment) return { deleted: false, occurrencesRemoved: 0 };
        if (investment.transfers?.length)
          throw validationError("investment.transfer-delete", "This holding has confirmed transfers.");
        if (investment.disposals?.length) {
          throw validationError(
            "investment.disposal-delete",
            "This holding has confirmed disposals.",
          );
        }
        if (investment.acquisition?.lots.some(lotPaymentId)) {
          throw validationError("investment.purchase-delete", "This holding has confirmed purchases linked to payments.");
        }

        const occurrences = await db.investmentOccurrences.where("parentId").equals(id).toArray();
        if (occurrences.length > 0) {
          await removeEventsFor(
            ctx,
            occurrences.map((occurrence) => occurrence.id),
          );
          await db.investmentOccurrences.where("parentId").equals(id).delete();
        }

        await db.investments.delete(id);
        return { deleted: true, occurrencesRemoved: occurrences.length };
      });
    },
  };
}

export type InvestmentOccurrencesRepository = {
  get(id: UUID): Promise<InvestmentOccurrence | null>;
  listByParent(parentId: UUID): Promise<InvestmentOccurrence[]>;
  create(draft: Draft<InvestmentOccurrence>): Promise<InvestmentOccurrence>;
  put(entity: InvestmentOccurrence): Promise<void>;
  update(id: UUID, patch: Partial<InvestmentOccurrence>): Promise<InvestmentOccurrence | null>;
  remove(id: UUID): Promise<boolean>;
};

export function investmentOccurrencesRepository(ctx: RepoContext): InvestmentOccurrencesRepository {
  const { db } = ctx;

  // reject a new write that would introduce an invalid payment relationship
  async function assertValidPaymentRefs(row: InvestmentOccurrence): Promise<void> {
    if (row.parentId && !(await db.investments.get(row.parentId))) {
      throw new Error("investment occurrence references a missing parent investment");
    }
    if (row.linkedTransactionId && !(await db.transactions.get(row.linkedTransactionId))) {
      throw new Error("investment occurrence references a missing linked transaction");
    }
  }

  async function assertPurchasePaymentPreserved(before: InvestmentOccurrence, after?: InvestmentOccurrence) {
    if (!before.linkedTransactionId || !before.parentId) return;
    const holding = await db.investments.get(before.parentId);
    const isLinked = holding?.acquisition?.lots.some((lot) =>
      lot.purchase?.kind === "linked" && lot.purchase.transactionId === before.linkedTransactionId);
    if (isLinked && (!after?.isContributed || after.parentId !== before.parentId ||
        after.linkedTransactionId !== before.linkedTransactionId ||
        (after.actualAmountMinor ?? after.expectedAmountMinor) !==
        (before.actualAmountMinor ?? before.expectedAmountMinor))) {
      throw validationError("investment.purchase-payment", "This contribution is linked to a confirmed investment purchase.");
    }
  }

  return {
    async get(id) {
      return (await db.investmentOccurrences.get(id)) ?? null;
    },

    async listByParent(parentId) {
      return db.investmentOccurrences.where("parentId").equals(parentId).toArray();
    },

    async create(draft) {
      const occurrence = withIdentity<InvestmentOccurrence>(ctx, draft);
      await write(ctx, async () => {
        await assertValidPaymentRefs(occurrence);
        await db.investmentOccurrences.put(occurrence);
        await syncOccurrenceEvent(ctx, occurrence);
      });
      return occurrence;
    },

    async put(entity) {
      await write(ctx, () => db.investmentOccurrences.put(entity)); // restore/legacy path; not validated
    },

    async update(id, patch) {
      return write(ctx, async () => {
        const existing = await db.investmentOccurrences.get(id);
        if (!existing) return null;
        const next = touched(ctx, { ...existing, ...patch, id });
        await assertPurchasePaymentPreserved(existing, next);
        await assertValidPaymentRefs(next);
        await db.investmentOccurrences.put(next);
        await syncOccurrenceEvent(ctx, next);
        return next;
      });
    },

    async remove(id) {
      return write(ctx, async () => {
        const occurrence = await db.investmentOccurrences.get(id);
        if (!occurrence) return false;
        await assertPurchasePaymentPreserved(occurrence);
        await removeEventsFor(ctx, [id]);
        await db.investmentOccurrences.delete(id);
        return true;
      });
    },
  };
}
