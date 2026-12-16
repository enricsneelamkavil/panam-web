/**
 * Credit-limit group repository — CC2-A.
 *
 * `CreditLimitGroup` is the single authoritative credit facility for a set of
 * member cards. Membership is expressed by `Account.creditLimitGroupId` — the
 * single source of truth; there is no separate membership table (CC-P01,
 * CC-P14). Each group carries exactly one authoritative limit; member cards do
 * not contribute duplicate limits to portfolio aggregation (CC-P03, CC-P05).
 *
 * Basic CRUD runs through `write` and is used by import/restore (full fidelity)
 * and by the lifecycle commands below. Lifecycle commands are configuration
 * changes, not financial transactions: they only repoint `creditLimitGroupId`
 * on accounts and mutate group metadata. Balances, transactions, events,
 * statements, dues, EMIs, card payments, income and expense are never changed
 * by group operations (CC-P10).
 */

import type { Account, CreditLimitGroup, Draft, Paise, UUID } from "@/domain/models/entities";
import { validationError } from "@/lib/result";

import type { RepoContext } from "./run";
import { touched, withIdentity, write } from "./run";

export type CreditLimitGroupsRepository = {
  get(id: UUID): Promise<CreditLimitGroup | null>;
  list(): Promise<CreditLimitGroup[]>;
  create(draft: Draft<CreditLimitGroup>): Promise<CreditLimitGroup>;
  /** Full-fidelity insert/replace (import, restore). */
  put(entity: CreditLimitGroup): Promise<void>;
  /** Patches a group in place, touching `updatedAt`. */
  update(id: UUID, patch: Partial<CreditLimitGroup>): Promise<CreditLimitGroup | null>;
  /** Deletes a group. Fails if the group still has members. */
  remove(id: UUID): Promise<boolean>;
  /** Members of a group (credit cards only). */
  members(groupId: UUID): Promise<Account[]>;
};

export function creditLimitGroupsRepository(ctx: RepoContext): CreditLimitGroupsRepository {
  const { db } = ctx;

  function assertValidLimit(limit: Paise): void {
    if (!Number.isSafeInteger(limit) || limit < 0) {
      throw validationError(
        "creditLimitGroup.invalid-limit",
        "The credit limit must be a non-negative whole number.",
        "creditLimitMinor",
      );
    }
  }

  return {
    async get(id) {
      return (await db.creditLimitGroups.get(id)) ?? null;
    },

    async list() {
      return db.creditLimitGroups.toArray();
    },

    async create(draft) {
      const group = withIdentity<CreditLimitGroup>(ctx, draft);
      assertValidLimit(group.creditLimitMinor);
      await write(ctx, async () => {
        await db.creditLimitGroups.put(group);
      });
      return group;
    },

    async put(entity) {
      assertValidLimit(entity.creditLimitMinor);
      await write(ctx, async () => {
        await db.creditLimitGroups.put(entity);
      });
    },

    async update(id, patch) {
      return write(ctx, async () => {
        const existing = await db.creditLimitGroups.get(id);
        if (!existing) return null;
        const next = touched(ctx, { ...existing, ...patch, id });
        assertValidLimit(next.creditLimitMinor);
        await db.creditLimitGroups.put(next);
        return next;
      });
    },

    async remove(id) {
      return write(ctx, async () => {
        const group = await db.creditLimitGroups.get(id);
        if (!group) return false;
        const members = await db.accounts
          .where("creditLimitGroupId")
          .equals(id)
          .toArray();
        if (members.length > 0) {
          throw validationError(
            "creditLimitGroup.not-empty",
            "Cannot delete a group that still has members. Remove or move all members first.",
          );
        }
        await db.creditLimitGroups.delete(id);
        return true;
      });
    },

    async members(groupId) {
      return db.accounts
        .where("creditLimitGroupId")
        .equals(groupId)
        .toArray();
    },
  };
}
