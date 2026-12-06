/** FP-4 atomic credit-card payment commands (not Lending). */
import type { CardPayment, CardPaymentType, UUID } from "@/domain/models/entities";
import { planCardPayment, type CardPaymentInput } from "@/domain/services/card";
import { err, ok, toAppError, type AppError, type Result } from "@/lib/result";

import { runUnitOfWork, type UnitOfWork } from "./unit-of-work";
import type { RepoContext } from "./run";

export type RecordCardPaymentInput = Omit<
  CardPaymentInput,
  "cardId" | "sourceCategoryId" | "extraAmountCategoryId"
> & {
  readonly cardId: UUID;
  readonly sourceCategoryId?: UUID;
  readonly extraAmountCategoryId?: UUID;
};

export type CardPaymentCommandOutcome = {
  readonly payment: CardPayment;
  readonly sourceTransactionId: UUID | null;
  readonly feeTransactionId: UUID | null;
};

async function creditCardBillCategoryId(
  uow: UnitOfWork,
  fallback?: UUID,
): Promise<UUID | undefined> {
  if (fallback) return fallback;
  const categories = await uow.categories.list();
  return categories.find((c) => c.name === "Credit Card Bill")?.id;
}

export async function recordCardPayment(
  ctx: RepoContext,
  input: RecordCardPaymentInput,
): Promise<Result<CardPaymentCommandOutcome>> {
  const type: CardPaymentType = input.type;
  const card = await ctx.db.accounts.get(input.cardId);
  if (!card || card.type !== "creditCard") {
    return err({ kind: "not-found", code: "card.not-found", message: "Credit card not found." });
  }
  if (input.sourceAccountId) {
    const source = await ctx.db.accounts.get(input.sourceAccountId);
    if (!source)
      return err({
        kind: "not-found",
        code: "source.not-found",
        message: "Source account not found.",
      });
  }

  try {
    const outcome = await runUnitOfWork(ctx, async (uow): Promise<CardPaymentCommandOutcome> => {
      const sourceCategoryId = await creditCardBillCategoryId(uow, input.sourceCategoryId);
      const plan = planCardPayment({ ...input, ...(sourceCategoryId ? { sourceCategoryId } : {}) });
      if (!plan.ok) throw new Error(plan.error.message);

      const sourceTransaction = plan.value.sourceTransaction
        ? await uow.transactions.create(plan.value.sourceTransaction)
        : null;
      const feeTransaction = plan.value.feeTransaction
        ? await uow.transactions.create(plan.value.feeTransaction)
        : null;

      const payment = await uow.cardPayments.create({
        type,
        amountMinor: input.amountMinor,
        feeAmountMinor: input.feeAmountMinor ?? 0,
        extraUnloggedAmountMinor: input.extraUnloggedAmountMinor ?? 0,
        date: input.date,
        note: input.note,
        cardId: input.cardId,
        ...(input.sourceAccountId ? { sourceAccountId: input.sourceAccountId } : {}),
        ...(input.extraAmountCategoryId
          ? { extraAmountCategoryId: input.extraAmountCategoryId }
          : {}),
        ...(sourceTransaction ? { sourceTransactionId: sourceTransaction.id } : {}),
        ...(feeTransaction ? { feeTransactionId: feeTransaction.id } : {}),
        // FP-CC-018: no separate card transaction is created; `cardTransactionId` not assigned.
      });

      await uow.rebuildEvents();
      return {
        payment,
        sourceTransactionId: sourceTransaction?.id ?? null,
        feeTransactionId: feeTransaction?.id ?? null,
      };
    });
    return ok(outcome);
  } catch (thrown) {
    const appError: AppError = toAppError(thrown, {
      kind: "storage",
      code: "storage.unavailable",
      message: "Card payment could not be recorded. Your local data has not been changed.",
    });
    return err(appError);
  }
}

export async function reverseCardPayment(
  ctx: RepoContext,
  paymentId: UUID,
): Promise<Result<{ paymentId: UUID }>> {
  try {
    const outcome = await runUnitOfWork(ctx, async (uow) => {
      const payment = await uow.cardPayments.get(paymentId);
      if (!payment) throw new Error("card payment not found");
      const sourceTransactionId = payment.sourceTransactionId ?? null;
      const feeTransactionId = payment.feeTransactionId ?? null;

      // reverse card delta once; then reverse + delete associated leg transactions
      await uow.cardPayments.remove(paymentId);
      if (sourceTransactionId) {
        const tx = await uow.transactions.get(sourceTransactionId);
        if (tx) await uow.transactions.remove(sourceTransactionId);
      }
      if (feeTransactionId) {
        const tx = await uow.transactions.get(feeTransactionId);
        if (tx) await uow.transactions.remove(feeTransactionId);
      }
      await uow.rebuildEvents();
      return { paymentId };
    });
    return ok(outcome);
  } catch (thrown) {
    const appError: AppError = toAppError(thrown, {
      kind: "storage",
      code: "storage.unavailable",
      message: "Card payment could not be reversed. Your local data has not been changed.",
    });
    return err(appError);
  }
}
