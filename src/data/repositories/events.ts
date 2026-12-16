/**
 * Derived `events` projection maintenance — D-01, `09` §8.1/§6.5.
 *
 * Source entities are authoritative; `events` is rebuilt/updated inside the
 * *same* transaction as the write that changes it. Two entry points:
 *
 * - `syncEvent` / `removeEventsFor` — incremental, called by repositories.
 * - `rebuildEvents` — full regeneration, idempotent (clear-then-insert).
 *
 * Only the sources the verified Swift `MoneyEventSync`/`MoneyEventMigration`
 * project are included: transactions, *paid* recurring occurrences,
 * *contributed* investment occurrences, *paid* EMI/loan installments, every
 * lending entry, and every card payment. Unpaid/uncontributed rows never
 * produce events.
 *
 * Deliberate divergence from iOS: deleting a source row deletes its event
 * (iOS nullifies `MoneyEvent.sourceTransaction` and keeps the row). Keeping a
 * source-less event would make `rebuildEvents()` non-idempotent, which D-01
 * forbids.
 */

import type { SyncStore } from "../cloud/sync";

import type { Draft, MoneyEvent, UUID } from "@/domain/models/entities";
import {
  projectCardPayment,
  projectEmiInstallment,
  projectInvestmentOccurrence,
  projectLendingEntry,
  projectLoanInstallment,
  projectRecurringOccurrence,
  projectTransaction,
} from "@/domain/events/projector";
import { newId } from "@/lib/ids";

import type { RepoContext } from "./run";
import { write } from "./run";

/** Replaces any existing event for the same source with `draft`. */
export async function syncEvent(ctx: RepoContext, draft: Draft<MoneyEvent>): Promise<MoneyEvent> {
  const now = ctx.now();
  const event: MoneyEvent = {
    ...draft,
    id: newId(),
    createdAt: now,
    updatedAt: now,
    deviceId: ctx.deviceId,
  };
  await ctx.db.events
    .where("sourceId")
    .equals(draft.sourceId)
    .filter((entry) => entry.sourceType === draft.sourceType)
    .delete();
  await ctx.db.events.put(event);
  return event;
}

/** Deletes every event projected from the given source ids. */
export async function removeEventsFor(
  ctx: RepoContext,
  sourceIds: readonly UUID[],
): Promise<number> {
  if (sourceIds.length === 0) return 0;
  let removed = 0;
  for (const id of sourceIds) {
    removed += await ctx.db.events.where("sourceId").equals(id).delete();
  }
  return removed;
}

/**
 * Projects every authoritative source into event drafts, in a stable order.
 * Read-only: used by `rebuildEvents` and by the drift check in
 * `integrity.ts`.
 */
export async function collectEventDrafts(ctx: RepoContext): Promise<Draft<MoneyEvent>[]> {
  const drafts: Draft<MoneyEvent>[] = [];

  for (const transaction of await ctx.db.transactions.toArray()) {
    drafts.push(projectTransaction(transaction));
  }

  const categories = await ctx.db.categories.toArray();
  const categoryName = new Map(categories.map((c) => [c.id, c.name] as const));
  const payments = await ctx.db.recurringPayments.toArray();
  const paymentById = new Map(payments.map((p) => [p.id, p] as const));
  for (const occurrence of await ctx.db.recurringOccurrences.toArray()) {
    if (!occurrence.isPaid) continue;
    const parent = occurrence.parentId ? paymentById.get(occurrence.parentId) : undefined;
    if (!parent) continue;
    const name = parent.categoryId ? categoryName.get(parent.categoryId) : undefined;
    drafts.push(projectRecurringOccurrence(parent, occurrence, name));
  }

  const investments = await ctx.db.investments.toArray();
  const investmentById = new Map(investments.map((i) => [i.id, i] as const));
  for (const occurrence of await ctx.db.investmentOccurrences.toArray()) {
    if (!occurrence.isContributed) continue;
    const parent = occurrence.parentId ? investmentById.get(occurrence.parentId) : undefined;
    if (!parent) continue;
    drafts.push(projectInvestmentOccurrence(parent, occurrence));
  }

  const emis = await ctx.db.creditCardEMIs.toArray();
  const emiById = new Map(emis.map((e) => [e.id, e] as const));
  for (const installment of await ctx.db.emiInstallments.toArray()) {
    if (!installment.isPaid) continue;
    const parent = installment.parentId ? emiById.get(installment.parentId) : undefined;
    if (!parent) continue;
    drafts.push(projectEmiInstallment(parent, installment));
  }

  const loans = await ctx.db.loans.toArray();
  const loanById = new Map(loans.map((l) => [l.id, l] as const));
  for (const installment of await ctx.db.loanInstallments.toArray()) {
    if (!installment.isPaid) continue;
    const parent = installment.parentId ? loanById.get(installment.parentId) : undefined;
    if (!parent) continue;
    drafts.push(projectLoanInstallment(parent, installment));
  }

  for (const entry of await ctx.db.lendingEntries.toArray()) {
    drafts.push(projectLendingEntry(entry));
  }

  for (const payment of await ctx.db.cardPayments.toArray()) {
    drafts.push(projectCardPayment(payment));
  }

  return drafts;
}

/** These stores supply fields or parent rows to the projection above. */
const projectionSources = new Set<SyncStore>([
  "transactions", "categories", "recurringPayments", "recurringOccurrences",
  "investments", "investmentOccurrences", "creditCardEMIs", "emiInstallments",
  "loans", "loanInstallments", "lendingEntries", "cardPayments",
]);

export function isEventProjectionSource(store: SyncStore) {
  return projectionSources.has(store);
}

/** Clears and regenerates the projection. Running it twice is a no-op. */
export async function rebuildEvents(ctx: RepoContext): Promise<{ inserted: number }> {
  return write(ctx, async () => {
    const drafts = await collectEventDrafts(ctx);
    const now = ctx.now();
    await ctx.db.events.clear();
    const events: MoneyEvent[] = drafts.map((draft) => ({
      ...draft,
      id: newId(),
      createdAt: now,
      updatedAt: now,
      deviceId: ctx.deviceId,
    }));
    await ctx.db.events.bulkPut(events);
    return { inserted: events.length };
  });
}
