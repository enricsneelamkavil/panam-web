/**
 * Recurring payments and occurrences — `03` §4, `09` §6.4/§8.1.
 *
 * - Deleting a `RecurringPayment` cascade-deletes its `RecurringOccurrence`s
 *   (`03` §4 row 4) and their derived events. Already-created transactions
 *   are independent rows and stay (`03` §4 does not cascade them).
 * - Occurrence writes keep the projection in step (D-01): paid rows project
 *   an event (with the parent's category name so the insurance-premium rule
 *   in `09` §8.1 applies), unpaid rows drop theirs.
 *
 * Marking an occurrence paid *and* creating its linked transaction is Phase 3
 * application logic; this repository only persists rows and projections.
 */

import type { Draft, RecurringOccurrence, RecurringPayment, UUID } from "@/domain/models/entities";
import { projectRecurringOccurrence } from "@/domain/events/projector";

import type { RepoContext } from "./run";
import { touched, withIdentity, write } from "./run";
import { removeEventsFor, syncEvent } from "./events";

/** Writes/removes the derived event for one occurrence inside the caller's tx. */
async function syncOccurrenceEvent(
  ctx: RepoContext,
  occurrence: RecurringOccurrence,
): Promise<void> {
  const { db } = ctx;
  if (!occurrence.isPaid || !occurrence.parentId) {
    await removeEventsFor(ctx, [occurrence.id]);
    return;
  }
  const parent = await db.recurringPayments.get(occurrence.parentId);
  if (!parent) {
    await removeEventsFor(ctx, [occurrence.id]);
    return;
  }
  const categoryName = parent.categoryId
    ? (await db.categories.get(parent.categoryId))?.name
    : undefined;
  await syncEvent(ctx, projectRecurringOccurrence(parent, occurrence, categoryName));
}

export type RecurringPaymentsRepository = {
  get(id: UUID): Promise<RecurringPayment | null>;
  list(): Promise<RecurringPayment[]>;
  create(draft: Draft<RecurringPayment>): Promise<RecurringPayment>;
  put(entity: RecurringPayment): Promise<void>;
  update(id: UUID, patch: Partial<RecurringPayment>): Promise<RecurringPayment | null>;
  /** Cascade-deletes occurrences (`03` §4). */
  remove(id: UUID): Promise<{ deleted: boolean; occurrencesRemoved: number }>;
};

export function recurringPaymentsRepository(ctx: RepoContext): RecurringPaymentsRepository {
  const { db } = ctx;

  return {
    async get(id) {
      return (await db.recurringPayments.get(id)) ?? null;
    },

    async list() {
      return db.recurringPayments.toArray();
    },

    async create(draft) {
      const payment = withIdentity<RecurringPayment>(ctx, draft);
      await write(ctx, () => db.recurringPayments.put(payment));
      return payment;
    },

    async put(entity) {
      await write(ctx, () => db.recurringPayments.put(entity));
    },

    async update(id, patch) {
      return write(ctx, async () => {
        const existing = await db.recurringPayments.get(id);
        if (!existing) return null;
        const next = touched(ctx, { ...existing, ...patch, id });
        await db.recurringPayments.put(next);
        return next;
      });
    },

    async remove(id) {
      return write(ctx, async () => {
        const payment = await db.recurringPayments.get(id);
        if (!payment) return { deleted: false, occurrencesRemoved: 0 };

        const occurrences = await db.recurringOccurrences.where("parentId").equals(id).toArray();
        if (occurrences.length > 0) {
          await removeEventsFor(
            ctx,
            occurrences.map((occurrence) => occurrence.id),
          );
          await db.recurringOccurrences.where("parentId").equals(id).delete();
        }

        await db.recurringPayments.delete(id);
        return { deleted: true, occurrencesRemoved: occurrences.length };
      });
    },
  };
}

export type RecurringOccurrencesRepository = {
  get(id: UUID): Promise<RecurringOccurrence | null>;
  listByParent(parentId: UUID): Promise<RecurringOccurrence[]>;
  create(draft: Draft<RecurringOccurrence>): Promise<RecurringOccurrence>;
  put(entity: RecurringOccurrence): Promise<void>;
  update(id: UUID, patch: Partial<RecurringOccurrence>): Promise<RecurringOccurrence | null>;
  remove(id: UUID): Promise<boolean>;
};

export function recurringOccurrencesRepository(ctx: RepoContext): RecurringOccurrencesRepository {
  const { db } = ctx;

  // reject a new write that would introduce an invalid payment relationship
  async function assertValidPaymentRefs(row: RecurringOccurrence): Promise<void> {
    if (row.parentId && !(await db.recurringPayments.get(row.parentId))) {
      throw new Error("recurring occurrence references a missing parent payment");
    }
    if (row.linkedTransactionId && !(await db.transactions.get(row.linkedTransactionId))) {
      throw new Error("recurring occurrence references a missing linked transaction");
    }
  }

  return {
    async get(id) {
      return (await db.recurringOccurrences.get(id)) ?? null;
    },

    async listByParent(parentId) {
      return db.recurringOccurrences.where("parentId").equals(parentId).toArray();
    },

    async create(draft) {
      const occurrence = withIdentity<RecurringOccurrence>(ctx, draft);
      await write(ctx, async () => {
        await assertValidPaymentRefs(occurrence);
        await db.recurringOccurrences.put(occurrence);
        await syncOccurrenceEvent(ctx, occurrence);
      });
      return occurrence;
    },

    async put(entity) {
      await write(ctx, () => db.recurringOccurrences.put(entity)); // restore/legacy path; not validated
    },

    async update(id, patch) {
      return write(ctx, async () => {
        const existing = await db.recurringOccurrences.get(id);
        if (!existing) return null;
        const next = touched(ctx, { ...existing, ...patch, id });
        await assertValidPaymentRefs(next);
        await db.recurringOccurrences.put(next);
        await syncOccurrenceEvent(ctx, next);
        return next;
      });
    },

    async remove(id) {
      return write(ctx, async () => {
        const occurrence = await db.recurringOccurrences.get(id);
        if (!occurrence) return false;
        await removeEventsFor(ctx, [id]);
        await db.recurringOccurrences.delete(id);
        return true;
      });
    },
  };
}
