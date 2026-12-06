/** FP-5 atomic lending commands. */
import type { LendingEntry, LendingKind, LocalDate, UUID } from "@/domain/models/entities";
import { createLendingEntry, settleUp, type SettleUpPlan } from "@/domain/services/lending";
import { err, ok, toAppError, type AppError, type Result } from "@/lib/result";

import { runUnitOfWork } from "./unit-of-work";
import type { RepoContext } from "./run";

export type RecordLendingInput = {
  readonly kind: LendingKind;
  readonly amountMinor: number;
  readonly personId: UUID;
  readonly occurredAt: number;
  readonly localDate: LocalDate;
  readonly note: string;
  readonly accountId?: UUID;
  readonly sourceTransactionId?: UUID;
  readonly isSplitDerived?: boolean;
};

export async function recordLendingEntry(
  ctx: RepoContext,
  input: RecordLendingInput,
): Promise<Result<{ entry: LendingEntry; transactionId: UUID | null }>> {
  const planned = createLendingEntry({ ...input });
  if (!planned.ok) return planned;
  try {
    const outcome = await runUnitOfWork(ctx, async (uow) => {
      const person = await uow.people.get(input.personId);
      if (!person) throw new Error("person not found");
      if (input.accountId) {
        const account = await uow.ctx.db.accounts.get(input.accountId);
        if (!account) throw new Error("account not found");
      }
      let transactionId: UUID | null = null;
      if (planned.value.transaction) {
        const tx = await uow.transactions.create(planned.value.transaction);
        transactionId = tx.id;
      }
      const entry = await uow.lendingEntries.create({
        ...planned.value.entry,
        ...(transactionId ? { linkedTransactionId: transactionId } : {}),
      });
      await uow.rebuildEvents();
      return { entry, transactionId };
    });
    return ok(outcome);
  } catch (thrown) {
    const appError: AppError = toAppError(thrown, {
      kind: "storage",
      code: "storage.unavailable",
      message: "Lending entry could not be saved. Your local data has not been changed.",
    });
    return err(appError);
  }
}

export async function settleUpAtomic(
  ctx: RepoContext,
  input: Parameters<typeof settleUp>[0],
): Promise<Result<{ entry: LendingEntry; transactionId: UUID | null; plan: SettleUpPlan }>> {
  const planned = settleUp(input);
  if (!planned.ok) return planned;
  try {
    const outcome = await runUnitOfWork(ctx, async (uow) => {
      const tx = await uow.transactions.create(planned.value.transaction);
      const entry = await uow.lendingEntries.create({
        ...planned.value.entry,
        linkedTransactionId: tx.id,
      });
      await uow.rebuildEvents();
      return { entry, transactionId: tx.id, plan: planned.value };
    });
    return ok(outcome);
  } catch (thrown) {
    const appError: AppError = toAppError(thrown, {
      kind: "storage",
      code: "storage.unavailable",
      message: "Settlement could not be saved. Your local data has not been changed.",
    });
    return err(appError);
  }
}

export async function removeLendingEntry(
  ctx: RepoContext,
  id: UUID,
): Promise<Result<{ id: UUID }>> {
  try {
    const outcome = await runUnitOfWork(ctx, async (uow) => {
      const entry = await uow.lendingEntries.get(id);
      if (!entry) throw new Error("lending entry not found");
      if (entry.sourceTransactionId)
        throw new Error(
          "split-derived lending entry is read-only; delete source transaction instead",
        );
      const linkedId = entry.linkedTransactionId ?? null;
      // no shared linked transaction
      if (linkedId) {
        const shared = await uow.ctx.db.lendingEntries
          .where("linkedTransactionId")
          .equals(linkedId)
          .count();
        if (shared > 1) throw new Error("linked transaction is shared");
      }
      // remove entry first then reverse + delete linked transaction
      await uow.lendingEntries.remove(id);
      if (linkedId) {
        const tx = await uow.transactions.get(linkedId);
        if (tx) await uow.transactions.remove(linkedId);
      }
      await uow.rebuildEvents();
      return { id };
    });
    return ok(outcome);
  } catch (thrown) {
    const appError: AppError = toAppError(thrown, {
      kind: "storage",
      code: "storage.unavailable",
      message: "Lending entry could not be deleted. Your local data has not been changed.",
    });
    return err(appError);
  }
}
