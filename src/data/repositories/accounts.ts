/**
 * Account repository — `09` §6.4, `05` §2.
 *
 * `remove` implements the **user-approved (2026-12-02) iOS-parity rule**:
 * every reference to the account is nullified and the account's transactions
 * are *kept* (verified `Panam/Models/Account+SafeDelete.swift`), because
 * `03-data-models.md` §4 lists all non-cascade relationships as nullify and
 * destroying transaction history on account delete was rejected. This
 * supersedes the earlier "delete linked transactions" wording in `09` §6.4,
 * which is corrected in the same pass.
 *
 * Writes run inside `write`; the method throws on failure so an enclosing
 * `UnitOfWork` can abort.
 */

import type { Account, AccountType, Draft, UUID } from "@/domain/models/entities";
import { validationError } from "@/lib/result";
import { lotPaymentId } from "../investment-purchase-links";

import type { RepoContext } from "./run";
import { touched, withIdentity, write } from "./run";

export type AccountsRepository = {
  get(id: UUID): Promise<Account | null>;
  list(): Promise<Account[]>;
  listByType(type: AccountType): Promise<Account[]>;
  create(draft: Draft<Account>): Promise<Account>;
  /** Full-fidelity insert/replace (import, restore). */
  put(entity: Account): Promise<void>;
  /** Patches an account in place, touching `updatedAt`. */
  update(id: UUID, patch: Partial<Account>): Promise<Account | null>;
  /** Nullifies every reference, then deletes the account. */
  remove(id: UUID): Promise<boolean>;
};

/** The account removal and membership commands share final-member cleanup. */
export async function removeEmptyCreditLimitGroup(ctx: RepoContext, groupId: UUID) {
  if (!(await ctx.db.accounts.where("creditLimitGroupId").equals(groupId).count()))
    await ctx.db.creditLimitGroups.delete(groupId);
}

function assertMembershipPreserved(before: Account | undefined, next: Account) {
  if (
    before?.creditLimitGroupId !== next.creditLimitGroupId ||
    (next.creditLimitGroupId !== undefined &&
      (next.type !== "creditCard" || next.deletedAt !== undefined ||
        before?.creditLimitMinor !== next.creditLimitMinor))
  ) {
    throw validationError(
      "creditLimitGroup.lifecycle-required",
      "Use a shared credit-limit command to change this card's membership or limit.",
    );
  }
}

export function accountsRepository(ctx: RepoContext): AccountsRepository {
  const { db } = ctx;

  async function assertDisposalAccountPreserved(before: Account, next: Account | null) {
    if (next && next.type === before.type && next.deletedAt === undefined) return;
    if ((!next || next.deletedAt !== undefined) && await db.investments
      .filter(({ accountId, transfers }) => accountId === before.id && !!transfers?.length).first())
      throw validationError("investment.transfer-account", "This account is linked to a confirmed investment transfer.");
    const credit = await db.transactions
      .where("accountId")
      .equals(before.id)
      .filter((tx) => tx.investmentDisposal !== undefined)
      .first();
    const holding =
      !next || next.deletedAt !== undefined
        ? await db.investments
            .filter((row) => row.accountId === before.id && !!row.disposals?.length)
            .first()
        : undefined;
    if (credit || holding)
      throw validationError(
        "investment.disposal-account",
        "This account is linked to confirmed investment disposal evidence.",
      );
  }

  return {
    async get(id) {
      return (await db.accounts.get(id)) ?? null;
    },

    async list() {
      return db.accounts.toArray();
    },

    async listByType(type) {
      return db.accounts.where("type").equals(type).toArray();
    },

    async create(draft) {
      const account = withIdentity<Account>(ctx, draft);
      await write(ctx, async () => {
        assertMembershipPreserved(undefined, account);
        await assertSingleCash(db, account.type, account.id);
        await db.accounts.put(account);
      });
      return account;
    },

    async put(entity) {
      await write(ctx, async () => {
        const before = await db.accounts.get(entity.id);
        assertMembershipPreserved(before, entity);
        if (before) await assertDisposalAccountPreserved(before, entity);
        await assertSingleCash(db, entity.type, entity.id);
        await db.accounts.put(entity);
      });
    },

    async update(id, patch) {
      return write(ctx, async () => {
        const existing = await db.accounts.get(id);
        if (!existing) return null;
        const next = touched(ctx, { ...existing, ...patch, id });
        assertMembershipPreserved(existing, next);
        await assertDisposalAccountPreserved(existing, next);
        await assertSingleCash(db, next.type, id);
        await db.accounts.put(next);
        return next;
      });
    },

    async remove(id) {
      return write(ctx, async () => {
        const account = await db.accounts.get(id);
        if (!account) return false;
        await assertDisposalAccountPreserved(account, null);
        const purchases = await db.investments.filter(({ acquisition }) =>
          acquisition?.lots.some(({ purchase }) => purchase !== undefined) ?? false).toArray();
        const paymentIds = new Set(purchases.flatMap(({ acquisition }) =>
          acquisition?.lots.map(lotPaymentId) ?? []));
        if (purchases.some(({ accountId }) => accountId === id) ||
            await db.transactions.where("accountId").equals(id).filter((tx) => paymentIds.has(tx.id)).first()) {
          throw validationError("investment.purchase-account", "This account is linked to a confirmed investment purchase.");
        }

        await db.transactions
          .where("accountId")
          .equals(id)
          .modify((t) => {
            delete t.accountId;
          });
        await db.transactions
          .where("toAccountId")
          .equals(id)
          .modify((t) => {
            delete t.toAccountId;
          });
        await db.transactions
          .filter(
            (transaction) =>
              transaction.additionalPaymentMethods?.some((method) => method.accountId === id) ??
              false,
          )
          .modify((transaction) => {
            for (const method of transaction.additionalPaymentMethods ?? []) {
              if (method.accountId === id) delete method.accountId;
            }
          });
        await db.events
          .where("accountId")
          .equals(id)
          .modify((e) => {
            delete e.accountId;
          });
        // `toAccountId` is not an events index (`09` §6.1) — filtered scan.
        await db.events
          .filter((e) => e.toAccountId === id)
          .modify((e) => {
            delete e.toAccountId;
          });
        await db.recurringPayments
          .where("accountId")
          .equals(id)
          .modify((p) => {
            delete p.accountId;
          });
        // `accountId` is not an investments/loans index (`09` §6.1).
        await db.investments
          .filter((i) => i.accountId === id)
          .modify((i) => {
            delete i.accountId;
          });
        await db.loans
          .filter((l) => l.accountId === id)
          .modify((l) => {
            delete l.accountId;
          });
        await db.creditCardEMIs
          .where("accountId")
          .equals(id)
          .modify((e) => {
            delete e.accountId;
          });
        await db.cardPayments
          .where("cardId")
          .equals(id)
          .modify((p) => {
            delete p.cardId;
          });
        await db.cardPayments
          .where("sourceAccountId")
          .equals(id)
          .modify((p) => {
            delete p.sourceAccountId;
          });

        await db.accounts.delete(id);
        if (account.creditLimitGroupId !== undefined)
          await removeEmptyCreditLimitGroup(ctx, account.creditLimitGroupId);
        return true;
      });
    },
  };
}

/**
 * FP-AC-003: at most one cash account. Throws inside the transaction so the
 * enclosing `UnitOfWork` aborts; nothing is persisted.
 */
async function assertSingleCash(
  db: RepoContext["db"],
  type: AccountType,
  selfId: UUID,
): Promise<void> {
  if (type !== "cash") return;
  const cashAccounts = await db.accounts.where("type").equals("cash").toArray();
  if (cashAccounts.some((account) => account.id !== selfId)) {
    throw validationError("account.cash-exists", "Only one cash account is allowed.", "type");
  }
}
