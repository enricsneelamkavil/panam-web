/**
 * Person repository — `03` §4, `09` §6.4.
 *
 * Delete rule (**user-approved 2026-12-02**): follow `09` §6.4 — delete the
 * person's `LendingEntry` rows *and* their `SplitAllocation`s, then nullify
 * every remaining reference (`RecurringPayment.personId`,
 * `Transaction.paidByPersonId`, `MoneyEvent.personId`).
 *
 * A split allocation without a person is an unusable row, so allocations that
 * point at this person are removed rather than orphaned; allocations that only
 * reference one of the deleted entries go with them (`03` §4 cascade
 * `SplitAllocation → LendingEntry` is one-directional, and iOS nullifies the
 * back-reference — we delete because `09` §6.4 explicitly lists the
 * allocations).
 *
 * Lending entries' `linkedTransaction` rows are **kept**: `03` §4 does not
 * cascade them and reversing/deleting them is Phase 5's
 * "delete entry → reverse linked transaction" work.
 */

import type { Person, UUID } from "@/domain/models/entities";

import type { RepoContext } from "./run";
import { touched, withIdentity, write } from "./run";
import { removeEventsFor } from "./events";

export type PeopleRepository = {
  get(id: UUID): Promise<Person | null>;
  list(): Promise<Person[]>;
  create(draft: { name: string }): Promise<Person>;
  put(entity: Person): Promise<void>;
  update(id: UUID, patch: Partial<Person>): Promise<Person | null>;
  /** Deletes entries + their allocations, nullifies the rest. */
  remove(
    id: UUID,
  ): Promise<{ deleted: boolean; entriesRemoved: number; allocationsRemoved: number }>;
};

export function peopleRepository(ctx: RepoContext): PeopleRepository {
  const { db } = ctx;

  return {
    async get(id) {
      return (await db.people.get(id)) ?? null;
    },

    async list() {
      return db.people.toArray();
    },

    async create(draft) {
      const person = withIdentity<Person>(ctx, draft);
      await write(ctx, () => db.people.put(person));
      return person;
    },

    async put(entity) {
      await write(ctx, () => db.people.put(entity));
    },

    async update(id, patch) {
      return write(ctx, async () => {
        const existing = await db.people.get(id);
        if (!existing) return null;
        const next = touched(ctx, { ...existing, ...patch, id });
        await db.people.put(next);
        return next;
      });
    },

    async remove(id) {
      return write(ctx, async () => {
        const person = await db.people.get(id);
        if (!person) return { deleted: false, entriesRemoved: 0, allocationsRemoved: 0 };

        const entries = await db.lendingEntries.where("personId").equals(id).toArray();
        const entryIds = entries.map((entry) => entry.id);

        // Cascade (`03` §4 row 3) + the person's own allocations (`09` §6.4).
        const byEntry = entryIds.length
          ? await db.splitAllocations.where("lendingEntryId").anyOf(entryIds).toArray()
          : [];
        const byPerson = await db.splitAllocations.where("personId").equals(id).toArray();
        const allocationIds = [...new Set([...byEntry, ...byPerson].map((a) => a.id))];

        if (allocationIds.length > 0) {
          await db.splitAllocations.where("id").anyOf(allocationIds).delete();
        }
        if (entryIds.length > 0) {
          await removeEventsFor(ctx, entryIds);
          await db.lendingEntries.where("id").anyOf(entryIds).delete();
        }

        // Nullify every remaining reference.
        // `personId` is not a recurringPayments index (`09` §6.1).
        await db.recurringPayments
          .filter((payment) => payment.personId === id)
          .modify((payment) => {
            delete payment.personId;
          });
        await db.transactions
          .where("paidByPersonId")
          .equals(id)
          .modify((transaction) => {
            delete transaction.paidByPersonId;
          });
        await db.events
          .where("personId")
          .equals(id)
          .modify((event) => {
            delete event.personId;
          });

        await db.people.delete(id);
        return {
          deleted: true,
          entriesRemoved: entries.length,
          allocationsRemoved: allocationIds.length,
        };
      });
    },
  };
}
