/**
 * Lending entries and split allocations — `03` §4, `09` §6.4, `05` §5.
 *
 * Cascade directions (both verified against iOS):
 *
 * - deleting a **split allocation** deletes the `LendingEntry` it owns
 *   (`03` §4 row 2);
 * - deleting a **lending entry** nullifies `SplitAllocation.lendingEntryId`
 *   (verified `LendingEntry+SafeDelete.swift` keeps the allocation).
 *
 * Neither path reverses the entry's `linkedTransaction`: `03` §4 does not
 * cascade it, and "delete entry → reverse linked transaction" is Phase 5 work.
 * The derived event is always written/removed with its source (D-01).
 */

import type { Draft, LendingEntry, SplitAllocation, UUID } from "@/domain/models/entities";
import { projectLendingEntry } from "@/domain/events/projector";

import type { RepoContext } from "./run";
import { touched, withIdentity, write } from "./run";
import { removeEventsFor, syncEvent } from "./events";

export type LendingEntriesRepository = {
  get(id: UUID): Promise<LendingEntry | null>;
  list(): Promise<LendingEntry[]>;
  listByPerson(personId: UUID): Promise<LendingEntry[]>;
  create(draft: Draft<LendingEntry>): Promise<LendingEntry>;
  put(entity: LendingEntry): Promise<void>;
  update(id: UUID, patch: Partial<LendingEntry>): Promise<LendingEntry | null>;
  /** Nullifies allocation links, removes the event, deletes the entry. */
  remove(id: UUID): Promise<boolean>;
};

export function lendingEntriesRepository(ctx: RepoContext): LendingEntriesRepository {
  const { db } = ctx;

  return {
    async get(id) {
      return (await db.lendingEntries.get(id)) ?? null;
    },

    async list() {
      return db.lendingEntries.toArray();
    },

    async listByPerson(personId) {
      return db.lendingEntries.where("personId").equals(personId).toArray();
    },

    async create(draft) {
      const entry = withIdentity<LendingEntry>(ctx, draft);
      await write(ctx, async () => {
        await db.lendingEntries.put(entry);
        await syncEvent(ctx, projectLendingEntry(entry));
      });
      return entry;
    },

    async put(entity) {
      await write(ctx, () => db.lendingEntries.put(entity));
    },

    async update(id, patch) {
      return write(ctx, async () => {
        const existing = await db.lendingEntries.get(id);
        if (!existing) return null;
        const next = touched(ctx, { ...existing, ...patch, id });
        // FP-LN-012: split-derived lending is read-only except amount/date/note.
        if (existing.sourceTransactionId) {
          const keys = Object.keys(patch);
          const allowed = new Set(["amountMinor", "occurredAt", "localDate", "note", "updatedAt"]);
          for (const key of keys) {
            if (!allowed.has(key))
              throw new Error("split-derived lending entry is read-only except amount/date/note");
          }
        }
        await db.lendingEntries.put(next);
        await syncEvent(ctx, projectLendingEntry(next));
        return next;
      });
    },

    async remove(id) {
      return write(ctx, async () => {
        const entry = await db.lendingEntries.get(id);
        if (!entry) return false;
        if (entry.sourceTransactionId)
          throw new Error(
            "split-derived lending entry is read-only; delete the source transaction instead",
          );

        await db.splitAllocations
          .where("lendingEntryId")
          .equals(id)
          .modify((allocation) => {
            delete allocation.lendingEntryId;
          });
        await removeEventsFor(ctx, [id]);
        await db.lendingEntries.delete(id);
        return true;
      });
    },
  };
}

export type SplitAllocationsRepository = {
  get(id: UUID): Promise<SplitAllocation | null>;
  listByTransaction(transactionId: UUID): Promise<SplitAllocation[]>;
  create(draft: Draft<SplitAllocation>): Promise<SplitAllocation>;
  put(entity: SplitAllocation): Promise<void>;
  update(id: UUID, patch: Partial<SplitAllocation>): Promise<SplitAllocation | null>;
  /** Cascade (`03` §4): deletes the allocation and the entry it owns. */
  remove(id: UUID): Promise<{ deleted: boolean; cascadedEntries: number }>;
};

export function splitAllocationsRepository(ctx: RepoContext): SplitAllocationsRepository {
  const { db } = ctx;

  return {
    async get(id) {
      return (await db.splitAllocations.get(id)) ?? null;
    },

    async listByTransaction(transactionId) {
      return db.splitAllocations.where("transactionId").equals(transactionId).toArray();
    },

    async create(draft) {
      const allocation = withIdentity<SplitAllocation>(ctx, draft);
      await write(ctx, () => db.splitAllocations.put(allocation));
      return allocation;
    },

    async put(entity) {
      await write(ctx, () => db.splitAllocations.put(entity));
    },

    async update(id, patch) {
      return write(ctx, async () => {
        const existing = await db.splitAllocations.get(id);
        if (!existing) return null;
        const next = touched(ctx, { ...existing, ...patch, id });
        await db.splitAllocations.put(next);
        return next;
      });
    },

    async remove(id) {
      return write(ctx, async () => {
        const allocation = await db.splitAllocations.get(id);
        if (!allocation) return { deleted: false, cascadedEntries: 0 };

        let cascadedEntries = 0;
        const entryId = allocation.lendingEntryId;
        if (entryId) {
          const entry = await db.lendingEntries.get(entryId);
          if (entry) {
            await removeEventsFor(ctx, [entryId]);
            await db.lendingEntries.delete(entryId);
            cascadedEntries = 1;
          }
        }

        await db.splitAllocations.delete(id);
        return { deleted: true, cascadedEntries };
      });
    },
  };
}
