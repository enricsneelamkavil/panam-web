/**
 * Category repository — `03` §4, `09` §6.4.
 *
 * Delete rule: `Category` has no cascade children; every reference is
 * nullified (`Transaction.categoryId`, `RecurringPayment.categoryId`,
 * `CardPayment.extraAmountCategoryId`, `MoneyEvent.categoryId`). The result
 * reports how many rows were still using the category so the UI can show the
 * documented "warn if in use" notice (`09` §6.4) *before* the user confirms.
 */

import type { Category, Draft, UUID } from "@/domain/models/entities";

import type { RepoContext } from "./run";
import { touched, withIdentity, write } from "./run";

export type CategoryUsage = {
  transactions: number;
  recurringPayments: number;
  cardPayments: number;
  events: number;
};

export type CategoriesRepository = {
  get(id: UUID): Promise<Category | null>;
  list(): Promise<Category[]>;
  listPresets(): Promise<Category[]>;
  create(draft: Draft<Category>): Promise<Category>;
  put(entity: Category): Promise<void>;
  update(id: UUID, patch: Partial<Category>): Promise<Category | null>;
  /** Counts in-use rows, then nullifies them and deletes the category. */
  usage(id: UUID): Promise<CategoryUsage>;
  remove(id: UUID): Promise<{ deleted: boolean; inUse: CategoryUsage }>;
};

export function categoriesRepository(ctx: RepoContext): CategoriesRepository {
  const { db } = ctx;

  async function usage(id: UUID): Promise<CategoryUsage> {
    return {
      transactions: await db.transactions.where("categoryId").equals(id).count(),
      recurringPayments: await db.recurringPayments.where("categoryId").equals(id).count(),
      cardPayments: await db.cardPayments.filter((p) => p.extraAmountCategoryId === id).count(),
      events: await db.events.where("categoryId").equals(id).count(),
    };
  }

  return {
    async get(id) {
      return (await db.categories.get(id)) ?? null;
    },

    async list() {
      return db.categories.toArray();
    },

    async listPresets() {
      // IndexedDB key paths cannot hold booleans (`equals(true)` throws a
      // DataError), so boolean predicates always use a filtered scan even
      // though `isPreset` is declared as an index in `09` §6.1.
      return db.categories.filter((category) => category.isPreset).toArray();
    },

    async create(draft) {
      const category = withIdentity<Category>(ctx, draft);
      await write(ctx, () => db.categories.put(category));
      return category;
    },

    async put(entity) {
      await write(ctx, () => db.categories.put(entity));
    },

    async update(id, patch) {
      return write(ctx, async () => {
        const existing = await db.categories.get(id);
        if (!existing) return null;
        const next = touched(ctx, { ...existing, ...patch, id });
        await db.categories.put(next);
        return next;
      });
    },

    usage,

    async remove(id) {
      return write(ctx, async () => {
        const category = await db.categories.get(id);
        if (!category) return { deleted: false, inUse: await usage(id) };

        const inUse = await usage(id);

        await db.transactions
          .where("categoryId")
          .equals(id)
          .modify((transaction) => {
            delete transaction.categoryId;
          });
        await db.recurringPayments
          .where("categoryId")
          .equals(id)
          .modify((payment) => {
            delete payment.categoryId;
          });
        await db.cardPayments
          .filter((payment) => payment.extraAmountCategoryId === id)
          .modify((payment) => {
            delete payment.extraAmountCategoryId;
          });
        await db.events
          .where("categoryId")
          .equals(id)
          .modify((event) => {
            delete event.categoryId;
          });

        await db.categories.delete(id);
        return { deleted: true, inUse };
      });
    },
  };
}
