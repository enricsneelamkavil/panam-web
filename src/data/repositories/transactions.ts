/**
 * Transaction repository — `09` §6.4, `05` §2.
 *
 * Write-path rules enforced here (not left to callers):
 *
 * - **Balance effects** (`05` §2.1–§2.3): `create` applies the delta, `update`
 *   reverses the old effect before applying the new one, `remove` reverses
 *   before deleting. `put` is the import/restore path and never touches
 *   balances — an imported account carries its own balance.
 * - **Cascade** (`03` §4): deleting a transaction deletes its
 *   `SplitAllocation`s and, through them, their `LendingEntry`s.
 * - **Nullify** (`03` §4, "all other relationships"): every remaining
 *   reference to the row is cleared (mirrors verified iOS
 *   `Transaction+SafeDelete.swift`), including un-setting the paid flag on
 *   occurrences/installments whose payment transaction is gone — iOS resets
 *   those flags in the same helper so a deleted payment cannot leave a
 *   "paid" row with no money movement behind it.
 * - **Events** (`D-01`): the derived event is written/removed inside the same
 *   transaction as the row it projects.
 *
 * Deleting a *lending entry's* linked transaction (Phase 5's "reverse linked
 * transaction") is out of scope here: `03` §4 does not cascade it.
 */

import { startOfLocalDayInstant } from "@/domain/dates";
import type { Draft, InvestmentDisposal, InvestmentDistribution, Transaction, UUID } from "@/domain/models/entities";
import { isTransferLike } from "@/domain/models/enums";
import { assertPaise } from "@/domain/money";
import {
  applyTransaction,
  applyTransfer,
  reverseTransaction,
  reverseTransfer,
} from "@/domain/services/balance";
import { projectTransaction } from "@/domain/events/projector";

import { compatibleDisposalCredit, eligibleProceedsAccount } from "../investment-disposals";
import {
  compatibleDistributionCredit,
  compatibleDistributionDebit,
  eligibleDistributionAccount,
  sameDistributionDebit,
} from "../investment-distributions";
import { isInvestmentPurchaseDebit, lotPaymentId, samePurchaseDebit } from "../investment-purchase-links";
import { validationError } from "@/lib/result";
import type { RepoContext } from "./run";
import { touched, withIdentity, write } from "./run";
import { removeEventsFor, syncEvent } from "./events";

export type TransactionsRepository = {
  get(id: UUID): Promise<Transaction | null>;
  list(): Promise<Transaction[]>;
  /** Indexed range over `[localDate]` — inclusive start, exclusive end. */
  listByDateRange(start: string, endExclusive: string): Promise<Transaction[]>;
  listByAccount(accountId: UUID): Promise<Transaction[]>;
  /** Creates the row, applies its balance effect, projects its event. */
  create(draft: Draft<Transaction>, id?: UUID): Promise<Transaction>;
  applyDisposalProceeds(disposal: InvestmentDisposal, note: string): Promise<void>;
  applyDistributionProceeds(distribution: InvestmentDistribution, note: string): Promise<void>;
  /** Raw insert/replace for import and restore (no balance effect). */
  put(entity: Transaction): Promise<void>;
  /** Reverses the old effect, applies the new one, re-projects the event. */
  update(id: UUID, patch: Partial<Transaction>): Promise<Transaction | null>;
  /** Reverses the balance effect, cascades, nullifies, deletes events. */
  remove(id: UUID): Promise<boolean>;
};

export function transactionsRepository(ctx: RepoContext): TransactionsRepository {
  const { db } = ctx;

  /** Applies both legs (transfer-like) or the single account leg. */
  async function applyBalance(tx: Transaction, sign: 1 | -1): Promise<void> {
    // Someone else paid: no account move; still user spend (`docs/05` §3.4).
    if (tx.paidByPersonId) return;
    const sourceId = tx.accountId;
    if (!sourceId) return;
    const source = await db.accounts.get(sourceId);
    if (!source) return;

    if (isTransferLike(tx.type) && tx.toAccountId) {
      const destination = await db.accounts.get(tx.toAccountId);
      if (sign === 1) {
        if (destination) {
          const { source: nextSource, destination: nextDestination } = applyTransfer(
            source,
            destination,
            tx.amountMinor,
          );
          await db.accounts.put(nextSource);
          await db.accounts.put(nextDestination);
        } else {
          // Dangling destination (imported FK): only the source leg can move.
          await db.accounts.put(applyTransaction(source, tx.amountMinor, "expense"));
        }
        return;
      }
      const { source: nextSource, destination: nextDestination } = reverseTransfer(
        source,
        destination ?? null,
        tx.amountMinor,
      );
      await db.accounts.put(nextSource);
      if (nextDestination) await db.accounts.put(nextDestination);
      return;
    }

    const fn = sign === 1 ? applyTransaction : reverseTransaction;
    await db.accounts.put(fn(source, tx.amountMinor, tx.type));
  }

  /** Reject a write that would introduce a dangling reference (`09` §6.4). */
  async function assertValidTransactionRefs(tx: Transaction): Promise<void> {
    if (tx.accountId && !(await db.accounts.get(tx.accountId))) {
      throw new Error("transaction references a missing account");
    }
    if (tx.toAccountId && !(await db.accounts.get(tx.toAccountId))) {
      throw new Error("transaction references a missing destination account");
    }
    if (tx.categoryId && !(await db.categories.get(tx.categoryId))) {
      throw new Error("transaction references a missing category");
    }
    if (tx.paidByPersonId && !(await db.people.get(tx.paidByPersonId))) {
      throw new Error("transaction references a missing person");
    }
    if (tx.refundedTransactionId) {
      const original = await db.transactions.get(tx.refundedTransactionId);
      if (!original) throw new Error("transaction references a missing original transaction");
      if (original.investmentDisposal) throw settledDisposal();
    }
    // A mismatched reference must not be persisted (`09` §6.4): a refund cannot
    // reference itself, and a transfer cannot target its own source account.
    if (tx.refundedTransactionId && tx.refundedTransactionId === tx.id) {
      throw new Error("transaction cannot reference itself as the original");
    }
    // No double-claim: an original expense cannot be claimed by two refunds.
    if (tx.refundedTransactionId) {
      const claimedBy = await db.transactions
        .where("refundedTransactionId")
        .equals(tx.refundedTransactionId)
        .toArray();
      if (claimedBy.some((refund) => refund.id !== tx.id)) {
        throw new Error("original transaction is already claimed by another refund");
      }
    }
    if (
      isTransferLike(tx.type) &&
      tx.toAccountId &&
      tx.accountId &&
      tx.toAccountId === tx.accountId
    ) {
      throw new Error("transfer destination account must differ from the source account");
    }
  }

  /**
   * Money is integer paise (`09` §7); a non-finite, non-integer or
   * out-of-range amount is invalid monetary value. Only `adjustment`
   * carries a *signed* amount; every other type must be non-negative.
   */
  function assertValidTransactionAmount(tx: Transaction): void {
    assertPaise(tx.amountMinor); // finite safe integer paise
    if (tx.amountMinor < 0 && tx.type !== "adjustment") {
      throw new Error("non-adjustment transaction amounts must be non-negative");
    }
  }

  async function belongsToPurchase(tx: Transaction): Promise<boolean> {
    return tx.investmentPurchase !== undefined || (isInvestmentPurchaseDebit(tx) && (await db.investments
      .filter(({ acquisition }) => acquisition?.lots.some((lot) => lotPaymentId(lot) === tx.id) ?? false)
      .first()) !== undefined);
  }

  async function belongsToDistribution(tx: Transaction): Promise<boolean> {
    if (tx.investmentDistribution) return true;
    return (await db.investments
      .filter(({ distributions }) => distributions?.some((d) => d.proceeds.transactionId === tx.id) ?? false)
      .first()) !== undefined;
  }

  const settledPurchase = () => validationError(
    "investment.purchase-payment",
    "This payment is linked to a confirmed investment purchase.",
  );

  const settledDisposal = () =>
    validationError(
      "investment.disposal-credit",
      "This credit is linked to a confirmed investment disposal.",
    );

  async function create(draft: Draft<Transaction>, id?: UUID) {
    const transaction = { ...withIdentity<Transaction>(ctx, draft), ...(id && { id }) };
    await write(ctx, async () => {
      if (transaction.investmentPurchase && transaction.investmentPurchase.lotId !== id) {
        throw settledPurchase();
      }
      if (id && (await db.transactions.get(id))) {
        throw new Error("Transaction ID already exists.");
      }
      assertValidTransactionAmount(transaction);
      await assertValidTransactionRefs(transaction);
      await applyBalance(transaction, 1);
      await db.transactions.put(transaction);
      await syncEvent(ctx, projectTransaction(transaction));
    });
    return transaction;
  }

  return {
    async get(id) {
      return (await db.transactions.get(id)) ?? null;
    },

    async list() {
      return db.transactions.toArray();
    },

    async listByDateRange(start, endExclusive) {
      return db.transactions.where("localDate").between(start, endExclusive).toArray();
    },

    async listByAccount(accountId) {
      return db.transactions.where("accountId").equals(accountId).toArray();
    },

    async create(draft, id) {
      if (draft.investmentDisposal) throw settledDisposal();
      return create(draft, id);
    },

    async applyDisposalProceeds(disposal, note) {
      const { proceeds, disposedOn, netProceedsMinor: amountMinor } = disposal;
      if (proceeds.kind === "historical") return;
      await write(ctx, async () => {
        const { accountId, transactionId } = proceeds;
        const investmentDisposal = { investmentId: disposal.investmentId, disposalId: disposal.id };
        const account = await db.accounts.get(accountId);
        if (!eligibleProceedsAccount(account))
          throw validationError(
            "investment.disposal-account",
            "Choose an available proceeds account.",
          );
        if (proceeds.kind === "funded") {
          const balance = applyTransaction(account, amountMinor, "income").balanceMinor;
          if (!Number.isSafeInteger(balance))
            throw validationError(
              "investment.disposal-overflow",
              "The resulting balance is too large.",
            );
          await create(
            {
              accountId,
              amountMinor,
              investmentDisposal,
              note,
              type: "income",
              occurredAt: startOfLocalDayInstant(disposedOn),
              localDate: disposedOn,
              isSplit: false,
              isLendingRepayment: false,
              isCardPaymentSettlement: false,
            },
            transactionId,
          );
        } else {
          const existing = await db.transactions.get(transactionId);
          if (
            !compatibleDisposalCredit(existing, accountId, amountMinor, disposedOn) ||
            existing.investmentDisposal
          ) {
            throw validationError(
              "investment.disposal-link",
              "Choose an eligible existing credit with the exact net proceeds.",
            );
          }
          const next = touched(ctx, { ...existing, investmentDisposal });
          await db.transactions.put(next);
          await syncEvent(ctx, projectTransaction(next));
        }
      });
    },

    async applyDistributionProceeds(distribution, note) {
      const { proceeds, kind, netAmountMinor: amountMinor, occurredOn } = distribution;
      if (proceeds.kind === "historical") return;
      await write(ctx, async () => {
        const { accountId, transactionId } = proceeds;
        const investmentDistribution = { investmentId: distribution.investmentId, distributionId: distribution.id };
        const account = await db.accounts.get(accountId!);
        if (!eligibleDistributionAccount(account))
          throw validationError(
            "investment.distribution-account",
            "Choose an available distribution account.",
          );
        if (!account) throw new Error("Distribution account not found.");
        if (proceeds.kind === "funded") {
          const isIncome = kind === "cashDividend";
          const type: Transaction["type"] = isIncome ? "income" : "expense";
          const balance = applyTransaction(account, amountMinor, type).balanceMinor;
          if (!Number.isSafeInteger(balance))
            throw validationError(
              "investment.distribution-overflow",
              "The resulting balance is too large.",
            );
          await create(
            {
              amountMinor,
              investmentDistribution,
              note,
              type,
              occurredAt: startOfLocalDayInstant(occurredOn),
              localDate: occurredOn,
              isSplit: false,
              isLendingRepayment: false,
              isCardPaymentSettlement: false,
              ...(accountId ? { accountId } : {}),
            },
            transactionId,
          );
        } else {
          const existing = await db.transactions.get(transactionId!);
          const compatible =
            kind === "cashDividend"
              ? compatibleDistributionCredit(existing!, accountId!, amountMinor, occurredOn)
              : compatibleDistributionDebit(existing!, accountId!, amountMinor, occurredOn);
          if (!compatible || existing!.investmentDistribution) {
            throw validationError(
              "investment.distribution-link",
              "Choose an eligible existing transaction with the exact amount.",
            );
          }
          const next = touched(ctx, { ...existing!, investmentDistribution });
          await db.transactions.put(next);
          await syncEvent(ctx, projectTransaction(next));
        }
      });
    },

    async put(entity) {
      await write(ctx, async () => {
        if (
          entity.investmentDisposal ||
          entity.investmentDistribution ||
          (await db.transactions.get(entity.id))?.investmentDisposal ||
          (await db.transactions.get(entity.id))?.investmentDistribution
        )
          throw settledDisposal();
        await db.transactions.put(entity);
      });
    },

    async update(id, patch) {
      return write(ctx, async () => {
        const existing = await db.transactions.get(id);
        if (!existing) return null;
        if (existing.investmentDisposal || existing.investmentDistribution || patch.investmentDisposal || patch.investmentDistribution) throw settledDisposal();
        const next = touched(ctx, { ...existing, ...patch, id });
        if (!samePurchaseDebit(existing, next) && await belongsToPurchase(existing)) {
          throw settledPurchase();
        }
        if (!existing.investmentPurchase && next.investmentPurchase) throw settledPurchase();
        if (!sameDistributionDebit(existing, next) && await belongsToDistribution(existing)) {
          throw settledDisposal();
        }
        if (!existing.investmentDistribution && next.investmentDistribution) throw settledDisposal();
        assertValidTransactionAmount(next);
        await assertValidTransactionRefs(next);
        await applyBalance(existing, -1);
        await applyBalance(next, 1);
        await db.transactions.put(next);
        await syncEvent(ctx, projectTransaction(next));
        return next;
      });
    },

    async remove(id) {
      return write(ctx, async () => {
        const transaction = await db.transactions.get(id);
        if (!transaction) return false;
        if (transaction.investmentDisposal || transaction.investmentDistribution) throw settledDisposal();
        if (await belongsToPurchase(transaction)) throw settledPurchase();
        if (await belongsToDistribution(transaction)) throw settledDisposal();

        // 1. Reverse the balance effect before anything disappears.
        await applyBalance(transaction, -1);

        // 2. Cascade (`03` §4): allocations first, then their lending entries.
        const allocations = await db.splitAllocations.where("transactionId").equals(id).toArray();
        const lendingEntryIds = allocations
          .map((allocation) => allocation.lendingEntryId)
          .filter((entryId): entryId is UUID => entryId !== undefined);
        if (lendingEntryIds.length > 0) {
          const entries = await db.lendingEntries.where("id").anyOf(lendingEntryIds).toArray();
          await removeEventsFor(
            ctx,
            entries.map((entry) => entry.id),
          );
          await db.lendingEntries.where("id").anyOf(lendingEntryIds).delete();
        }
        await db.splitAllocations.where("transactionId").equals(id).delete();

        // 3. Nullify every other reference (verified iOS safelyDelete order).
        await db.transactions
          .where("refundedTransactionId")
          .equals(id)
          .modify((refund) => {
            delete refund.refundedTransactionId;
          });

        // Occurrences: unlink and un-pay when this row was their payment.
        // Un-paying drops the row out of the projection, so its derived event
        // must go in the same transaction or `events` would drift (D-01).
        const unprojected: string[] = [];
        await db.recurringOccurrences
          .filter((occurrence) => occurrence.linkedTransactionId === id)
          .modify((occurrence) => {
            delete occurrence.linkedTransactionId;
            if (occurrence.isPaid) {
              occurrence.isPaid = false;
              delete occurrence.actualAmountMinor;
              delete occurrence.paidDate;
              unprojected.push(occurrence.id);
            }
          });
        await db.investmentOccurrences
          .filter((occurrence) => occurrence.linkedTransactionId === id)
          .modify((occurrence) => {
            delete occurrence.linkedTransactionId;
            if (occurrence.isContributed) {
              occurrence.isContributed = false;
              delete occurrence.actualAmountMinor;
              delete occurrence.contributedDate;
              unprojected.push(occurrence.id);
            }
          });
        for (const table of [db.emiInstallments, db.loanInstallments]) {
          await table
            .filter((installment) => installment.linkedTransactionId === id)
            .modify((installment) => {
              delete installment.linkedTransactionId;
              if (installment.isPaid) {
                installment.isPaid = false;
                delete installment.paidDate;
                unprojected.push(installment.id);
              }
            });
        }
        await removeEventsFor(ctx, unprojected);

        await db.lendingEntries
          .filter((entry) => entry.linkedTransactionId === id || entry.sourceTransactionId === id)
          .modify((entry) => {
            delete entry.linkedTransactionId;
            delete entry.sourceTransactionId;
          });

        await db.cardPayments
          .filter(
            (payment) =>
              payment.cardTransactionId === id ||
              payment.sourceTransactionId === id ||
              payment.feeTransactionId === id,
          )
          .modify((payment) => {
            delete payment.cardTransactionId;
            delete payment.sourceTransactionId;
            delete payment.feeTransactionId;
          });

        // 4. Derived event goes with its source.
        await removeEventsFor(ctx, [id]);

        await db.transactions.delete(id);
        return true;
      });
    },
  };
}
