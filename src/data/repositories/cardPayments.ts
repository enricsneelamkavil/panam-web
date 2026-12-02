/**
 * Card payments — `05` §2.4, `09` §6.4/§8.1.
 *
 * The card's own ledger moves **directly**, not through a transaction
 * (verified `CardPayment.record`: `card.balance -= amount`). This repository
 * owns exactly that delta:
 *
 * - `create` applies `cardPaymentCardDelta(amount)` to the card account;
 * - `update` reverses the old delta before applying the new one;
 * - `remove` reverses it, drops the derived event, deletes the row;
 * - `put` (import/restore) never touches balances.
 *
 * The *leg* transactions (`sourceTransaction`, `feeTransaction`) are created
 * by the Phase 7 "record payment" command through the transactions
 * repository. Deleting a payment keeps those rows: `03` §4 does not cascade
 * `CardPayment → Transaction` (iOS `CardPayment.reverse()` deletes them —
 * divergence recorded for the Phase 7 decision, keeping history is the
 * non-destructive reading of `03` §4).
 */

import type { CardPayment, Draft, UUID } from "@/domain/models/entities";
import { cardPaymentCardDelta } from "@/domain/services/balance";
import { projectCardPayment } from "@/domain/events/projector";

import type { RepoContext } from "./run";
import { touched, withIdentity, write } from "./run";
import { removeEventsFor, syncEvent } from "./events";

/** Moves the card balance by `sign * cardPaymentCardDelta(amount)`. */
async function applyCardDelta(
  ctx: RepoContext,
  cardId: UUID | undefined,
  amountMinor: number,
  sign: 1 | -1,
): Promise<void> {
  if (!cardId) return;
  const card = await ctx.db.accounts.get(cardId);
  if (!card) return;
  await ctx.db.accounts.put({
    ...card,
    balanceMinor: card.balanceMinor + sign * cardPaymentCardDelta(amountMinor),
    updatedAt: ctx.now(),
  });
}

export type CardPaymentsRepository = {
  get(id: UUID): Promise<CardPayment | null>;
  list(): Promise<CardPayment[]>;
  listByCard(cardId: UUID): Promise<CardPayment[]>;
  create(draft: Draft<CardPayment>): Promise<CardPayment>;
  put(entity: CardPayment): Promise<void>;
  update(id: UUID, patch: Partial<CardPayment>): Promise<CardPayment | null>;
  remove(id: UUID): Promise<boolean>;
};

export function cardPaymentsRepository(ctx: RepoContext): CardPaymentsRepository {
  const { db } = ctx;

  return {
    async get(id) {
      return (await db.cardPayments.get(id)) ?? null;
    },

    async list() {
      return db.cardPayments.toArray();
    },

    async listByCard(cardId) {
      return db.cardPayments.where("cardId").equals(cardId).toArray();
    },

    async create(draft) {
      const payment = withIdentity<CardPayment>(ctx, draft);
      await write(ctx, async () => {
        await applyCardDelta(ctx, payment.cardId, payment.amountMinor, 1);
        await db.cardPayments.put(payment);
        await syncEvent(ctx, projectCardPayment(payment));
      });
      return payment;
    },

    async put(entity) {
      await write(ctx, () => db.cardPayments.put(entity));
    },

    async update(id, patch) {
      return write(ctx, async () => {
        const existing = await db.cardPayments.get(id);
        if (!existing) return null;
        const next = touched(ctx, { ...existing, ...patch, id });
        await applyCardDelta(ctx, existing.cardId, existing.amountMinor, -1);
        await applyCardDelta(ctx, next.cardId, next.amountMinor, 1);
        await db.cardPayments.put(next);
        await syncEvent(ctx, projectCardPayment(next));
        return next;
      });
    },

    async remove(id) {
      return write(ctx, async () => {
        const payment = await db.cardPayments.get(id);
        if (!payment) return false;
        await applyCardDelta(ctx, payment.cardId, payment.amountMinor, -1);
        await removeEventsFor(ctx, [id]);
        await db.cardPayments.delete(id);
        return true;
      });
    },
  };
}
