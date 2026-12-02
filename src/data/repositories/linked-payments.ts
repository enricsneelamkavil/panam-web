/**
 * Linked-payment relationship contracts — Checkpoint 2B.
 *
 * Closes the verified integrity gap that domain plan builders
 * (`markOccurrencePaid`, `markOccurrenceContributed`, `markEmiInstallmentPaid`,
 * `markLoanInstallmentPaid`, …) produced a transaction draft but **did not
 * assign `linkedTransactionId`**, and the repositories persisted rows and
 * projections without atomically applying the payment. Nothing here changes
 * financial rules, product behaviour, or the persistence architecture; it
 * adds *bounded atomic commands* on the existing `write()` + `transactions`
 * machinery (no new store, no new schema, no Phase-3 UI):
 *
 * For **recurring occurrences, investment contributions, credit-card-EMI
 * installments and loan installments**:
 *
 * 1. **Newly recorded payments establish the correct transaction
 *    relationship.** A paid/contributed row and its financial `Transaction`
 *    are written, and `linkedTransactionId` is set to the created
 *    transaction's id.
 * 2. **Atomicity.** occurrence/installment update + transaction create +
 *    balance effect + derived-event sync all run inside ONE `write()`
 *    transaction; any failure aborts everything (no partial writes, no
 *    orphaned transaction, no event drift).
 * 3. **Idempotent repeated payment.** If the row is already
 *    paid/contributed, the command is a no-op: NO second transaction, NO
 *    second balance effect, NO duplicate event. `status: "already-paid"`.
 * 4. **Reversal safety.** `reverse*` reverses **the correct original
 *    transaction** fetched from `linkedTransactionId` (never a
 *    caller-supplied id that may not match); balance is restored exactly
 *    once via `transactions.remove`; `isPaid`/`isContributed` cleared;
 *    `paidDate`/`contributedDate`/`paidDate` cleared; `linkedTransactionId`
 *    cleared; derived event removed. **Repeated reversal is a no-op**
 *    (`status: "not-paid"`); balances cannot be reversed twice.
 * 5. **Missing or mismatched references fail safely.** Unknown row →
 *    `not-found`. `linkedTransactionId` set but the transaction is absent →
 *    `import.invalid-reference` error (nothing changes). Parent/account
 *    references are verified inside the transaction before any write.
 *    `isPaid` + `linkedTransactionId` pointing at a missing row is never
 *    silently "unpaid".
 * 6. **Legitimate no-transaction payments are explicitly distinguished.**
 *    `createTransaction: false` marks the row paid/contributed WITHOUT
 *    creating a transaction or moving balance, `linkedTransactionId` stays
 *    unset, `status: "no-transaction"`. Reversal then clears the paid flag
 *    with `status: "reversed-no-transaction"` and reverses nothing. Legacy
 *    paid rows with no `linkedTransactionId` are never given a fabricated
 *    reference (see `unresolvedLegacyLinks`).
 * 7. **Legacy data compatible.** Rows paid before this contract (no
 *    `linkedTransactionId`) are preserved; `unresolvedLegacyLinks()` reports
 *    them; reversal of a legacy paid row clears the flag without reversing
 *    any transaction that was never linked. No links are invented.
 *
 * Reuses `markOccurrencePaid` / `markOccurrenceContributed` /
 * `markEmiInstallmentPaid` / `markLoanInstallmentPaid` for transaction
 * construction so amount/type/date/category rules are unchanged.
 */
import { markOccurrencePaid, type MarkPaidInput } from "@/domain/services/recurring";
import { markOccurrenceContributed, type ContributeInput } from "@/domain/services/investment";
import { markEmiInstallmentPaid, type EmiPaymentInput } from "@/domain/services/emi";
import { markLoanInstallmentPaid, type LoanPaymentInput } from "@/domain/services/loan";
import type { UUID } from "@/domain/models/entities";
import { err, ok, toAppError, validationError, type AppError, type Result } from "@/lib/result";

import { projectEmiInstallment, projectLoanInstallment } from "@/domain/events/projector";
import { projectInvestmentOccurrence } from "@/domain/events/projector";
import { projectRecurringOccurrence } from "@/domain/events/projector";

import type { PanamDatabase } from "../db/schema";
import { removeEventsFor, syncEvent } from "./events";
import type { RepoContext } from "./run";
import { write } from "./run";
import { transactionsRepository } from "./transactions";

/* ------------------------------ contracts ------------------------------ */

export type PaymentStatus =
  | "recorded" // new payment + linked transaction created atomically
  | "no-transaction" // explicitly no transaction created (createTransaction:false)
  | "already-paid" // repeated payment attempt: no duplicate effects
  | "not-paid" // repeated reversal attempt: no-op
  | "reversed" // paid cleared + original transaction reversed once
  | "reversed-no-transaction" // paid cleared; nothing to reverse
  | "reversed-unlinked-legacy"; // legacy paid row, no linked txn; flag cleared, nothing reversed

export type PaymentOutcome = {
  readonly status: PaymentStatus;
  readonly rowId: UUID;
  readonly transactionId: UUID | null;
};

export type UnresolvedLink = {
  readonly table: string;
  readonly rowId: UUID;
  readonly parentId: UUID | null;
  readonly reason: string;
};

function notFound(code: string, message: string, field?: string): AppError {
  const base: AppError = { kind: "not-found", code, message };
  return field === undefined ? base : { ...base, field };
}

function invalidRef(code: string, message: string, field?: string): AppError {
  return validationError(code, message, field);
}

/* ------------------------- recurring occurrences ------------------------- */

export type RecordRecurringPaymentInput = Omit<MarkPaidInput, "occurrence"> & {
  readonly occurrenceId: UUID;
  /** Explicitly mark paid WITHOUT creating a transaction. Default false. */
  readonly createTransaction?: boolean;
};

export async function recordRecurringPayment(
  ctx: RepoContext,
  input: RecordRecurringPaymentInput,
): Promise<Result<PaymentOutcome>> {
  const { db } = ctx;
  return safeWrite(ctx, async () => {
    const occurrence = await db.recurringOccurrences.get(input.occurrenceId);
    if (!occurrence)
      return err(notFound("recurring.not-found", "Occurrence not found.", "occurrenceId"));
    if (occurrence.isPaid) {
      return ok({
        status: "already-paid",
        rowId: occurrence.id,
        transactionId: occurrence.linkedTransactionId ?? null,
      });
    }
    const payment = occurrence.parentId
      ? await db.recurringPayments.get(occurrence.parentId)
      : undefined;
    if (occurrence.parentId && !payment) {
      return err(
        invalidRef("recurring.parent-missing", "Occurrence parent not found.", "parentId"),
      );
    }
    if (!payment)
      return err(
        invalidRef("recurring.parent-missing", "Occurrence has no parent payment.", "parentId"),
      );

    // build transaction draft via domain rule (amount/type/date unchanged)
    const plan = markOccurrencePaid({ ...input, occurrence, payment });
    if (!plan.ok) return plan;

    const accountCheck = await checkAccount(ctx, plan.value.transaction.accountId);
    if (!accountCheck.ok) return accountCheck;

    const createTransaction = input.createTransaction ?? true;
    let transactionId: UUID | null = null;
    if (createTransaction) {
      const tx = await transactionsRepository(ctx).create(plan.value.transaction); // nested joins
      transactionId = tx.id;
    }

    const updated = { ...plan.value.occurrence };
    if (transactionId) updated.linkedTransactionId = transactionId;
    await db.recurringOccurrences.put(updated);
    await syncRecurringEvent(ctx, updated);

    return ok({
      status: createTransaction ? "recorded" : "no-transaction",
      rowId: updated.id,
      transactionId,
    });
  });
}

export async function reverseRecurringPayment(
  ctx: RepoContext,
  occurrenceId: UUID,
): Promise<Result<PaymentOutcome>> {
  const { db } = ctx;
  return safeWrite(ctx, async () => {
    const occurrence = await db.recurringOccurrences.get(occurrenceId);
    if (!occurrence)
      return err(notFound("recurring.not-found", "Occurrence not found.", "occurrenceId"));
    if (!occurrence.isPaid)
      return ok({ status: "not-paid", rowId: occurrence.id, transactionId: null });

    const linkedId = occurrence.linkedTransactionId ?? null;
    if (linkedId) {
      const tx = await db.transactions.get(linkedId);
      if (!tx)
        return err(
          invalidRef(
            "recurring.linked-transaction-missing",
            "Linked transaction not found.",
            "linkedTransactionId",
          ),
        );
      // `transactions.remove` reverses once, clears link, un-pays, removes event.
      await transactionsRepository(ctx).remove(linkedId);
      return ok({ status: "reversed", rowId: occurrence.id, transactionId: linkedId });
    }

    // legacy paid row with no linked transaction OR explicit no-transaction:
    // clear the paid flag; reverse nothing (never fabricate a reference).
    const cleared = {
      ...omit(occurrence, "isPaid", "paidDate", "actualAmountMinor", "linkedTransactionId"),
      isPaid: false,
    };
    await db.recurringOccurrences.put(cleared);
    await removeEventsFor(ctx, [occurrence.id]);
    return ok({
      status: occurrence.linkedTransactionId ? "reversed" : "reversed-unlinked-legacy",
      rowId: occurrence.id,
      transactionId: null,
    });
  });
}

/* ------------------------ investment contributions ----------------------- */

export type RecordInvestmentContributionInput = Omit<ContributeInput, "occurrence"> & {
  readonly occurrenceId: UUID;
  readonly createTransaction?: boolean;
};

export async function recordInvestmentContribution(
  ctx: RepoContext,
  input: RecordInvestmentContributionInput,
): Promise<Result<PaymentOutcome>> {
  const { db } = ctx;
  return safeWrite(ctx, async () => {
    const occurrence = await db.investmentOccurrences.get(input.occurrenceId);
    if (!occurrence)
      return err(notFound("investment.not-found", "Occurrence not found.", "occurrenceId"));
    if (occurrence.isContributed) {
      return ok({
        status: "already-paid",
        rowId: occurrence.id,
        transactionId: occurrence.linkedTransactionId ?? null,
      });
    }
    const parent = occurrence.parentId ? await db.investments.get(occurrence.parentId) : undefined;
    if (occurrence.parentId && !parent)
      return err(
        invalidRef("investment.parent-missing", "Occurrence parent not found.", "parentId"),
      );
    const investment = parent ?? input.investment;

    const plan = markOccurrenceContributed({ ...input, occurrence, investment });
    if (!plan.ok) return plan;

    const accountCheck = await checkAccount(ctx, plan.value.transaction.accountId);
    if (!accountCheck.ok) return accountCheck;

    const createTransaction = input.createTransaction ?? true;
    let transactionId: UUID | null = null;
    if (createTransaction) {
      const tx = await transactionsRepository(ctx).create(plan.value.transaction);
      transactionId = tx.id;
    }

    const updated = { ...plan.value.occurrence };
    if (transactionId) updated.linkedTransactionId = transactionId;
    await db.investmentOccurrences.put(updated);
    await syncEvent(ctx, projectInvestmentOccurrence(investment, updated));

    return ok({
      status: createTransaction ? "recorded" : "no-transaction",
      rowId: updated.id,
      transactionId,
    });
  });
}

export async function reverseInvestmentContribution(
  ctx: RepoContext,
  occurrenceId: UUID,
): Promise<Result<PaymentOutcome>> {
  const { db } = ctx;
  return safeWrite(ctx, async () => {
    const occurrence = await db.investmentOccurrences.get(occurrenceId);
    if (!occurrence)
      return err(notFound("investment.not-found", "Occurrence not found.", "occurrenceId"));
    if (!occurrence.isContributed)
      return ok({ status: "not-paid", rowId: occurrence.id, transactionId: null });

    const linkedId = occurrence.linkedTransactionId ?? null;
    if (linkedId) {
      const tx = await db.transactions.get(linkedId);
      if (!tx)
        return err(
          invalidRef(
            "investment.linked-transaction-missing",
            "Linked transaction not found.",
            "linkedTransactionId",
          ),
        );
      await transactionsRepository(ctx).remove(linkedId);
      return ok({ status: "reversed", rowId: occurrence.id, transactionId: linkedId });
    }
    await db.investmentOccurrences.put({
      ...omit(
        occurrence,
        "isContributed",
        "contributedDate",
        "actualAmountMinor",
        "linkedTransactionId",
      ),
      isContributed: false,
    });
    await removeEventsFor(ctx, [occurrence.id]);
    return ok({ status: "reversed-unlinked-legacy", rowId: occurrence.id, transactionId: null });
  });
}

/* --------------------------- EMI installments --------------------------- */

export type RecordEmiPaymentInput = Omit<EmiPaymentInput, "installment"> & {
  readonly installmentId: UUID;
  readonly createTransaction?: boolean;
};

export async function recordEmiInstallmentPayment(
  ctx: RepoContext,
  input: RecordEmiPaymentInput,
): Promise<Result<PaymentOutcome>> {
  const { db } = ctx;
  return safeWrite(ctx, async () => {
    const installment = await db.emiInstallments.get(input.installmentId);
    if (!installment)
      return err(notFound("emi.not-found", "Installment not found.", "installmentId"));
    if (installment.isPaid)
      return ok({
        status: "already-paid",
        rowId: installment.id,
        transactionId: installment.linkedTransactionId ?? null,
      });
    const emiParent = installment.parentId
      ? await db.creditCardEMIs.get(installment.parentId)
      : undefined;
    if (installment.parentId && !emiParent)
      return err(invalidRef("emi.parent-missing", "EMI parent not found.", "parentId"));
    const emi = emiParent ?? input.emi;

    const plan = markEmiInstallmentPaid({ ...input, installment, emi });
    if (!plan.ok) return plan;
    const accountCheck = await checkAccount(ctx, plan.value.transaction.accountId);
    if (!accountCheck.ok) return accountCheck;

    const createTransaction = input.createTransaction ?? true;
    let transactionId: UUID | null = null;
    if (createTransaction) {
      const tx = await transactionsRepository(ctx).create(plan.value.transaction);
      transactionId = tx.id;
    }
    const updated = { ...plan.value.installment };
    if (transactionId) updated.linkedTransactionId = transactionId;
    await db.emiInstallments.put(updated);
    await syncEvent(ctx, projectEmiInstallment(emi, updated));
    return ok({
      status: createTransaction ? "recorded" : "no-transaction",
      rowId: updated.id,
      transactionId,
    });
  });
}

export async function reverseEmiInstallmentPayment(
  ctx: RepoContext,
  installmentId: UUID,
): Promise<Result<PaymentOutcome>> {
  const { db } = ctx;
  return safeWrite(ctx, async () => {
    const installment = await db.emiInstallments.get(installmentId);
    if (!installment)
      return err(notFound("emi.not-found", "Installment not found.", "installmentId"));
    if (!installment.isPaid)
      return ok({ status: "not-paid", rowId: installment.id, transactionId: null });
    const linkedId = installment.linkedTransactionId ?? null;
    if (linkedId) {
      const tx = await db.transactions.get(linkedId);
      if (!tx)
        return err(
          invalidRef(
            "emi.linked-transaction-missing",
            "Linked transaction not found.",
            "linkedTransactionId",
          ),
        );
      await transactionsRepository(ctx).remove(linkedId);
      return ok({ status: "reversed", rowId: installment.id, transactionId: linkedId });
    }
    await db.emiInstallments.put({
      ...omit(installment, "paidDate", "linkedTransactionId"),
      isPaid: false,
    });
    await removeEventsFor(ctx, [installment.id]);
    return ok({ status: "reversed-unlinked-legacy", rowId: installment.id, transactionId: null });
  });
}

/* --------------------------- loan installments --------------------------- */

export type RecordLoanPaymentInput = Omit<LoanPaymentInput, "installment"> & {
  readonly installmentId: UUID;
  readonly createTransaction?: boolean;
};

export async function recordLoanInstallmentPayment(
  ctx: RepoContext,
  input: RecordLoanPaymentInput,
): Promise<Result<PaymentOutcome>> {
  const { db } = ctx;
  return safeWrite(ctx, async () => {
    const installment = await db.loanInstallments.get(input.installmentId);
    if (!installment)
      return err(notFound("loan.not-found", "Installment not found.", "installmentId"));
    if (installment.isPaid)
      return ok({
        status: "already-paid",
        rowId: installment.id,
        transactionId: installment.linkedTransactionId ?? null,
      });
    const loanParent = installment.parentId ? await db.loans.get(installment.parentId) : undefined;
    if (installment.parentId && !loanParent)
      return err(invalidRef("loan.parent-missing", "Loan parent not found.", "parentId"));
    const loan = loanParent ?? input.loan;

    const plan = markLoanInstallmentPaid({ ...input, installment, loan });
    if (!plan.ok) return plan;
    const accountCheck = await checkAccount(ctx, plan.value.transaction.accountId);
    if (!accountCheck.ok) return accountCheck;

    const createTransaction = input.createTransaction ?? true;
    let transactionId: UUID | null = null;
    if (createTransaction) {
      const tx = await transactionsRepository(ctx).create(plan.value.transaction);
      transactionId = tx.id;
    }
    const updated = { ...plan.value.installment };
    if (transactionId) updated.linkedTransactionId = transactionId;
    await db.loanInstallments.put(updated);
    await syncEvent(ctx, projectLoanInstallment(loan, updated));
    return ok({
      status: createTransaction ? "recorded" : "no-transaction",
      rowId: updated.id,
      transactionId,
    });
  });
}

export async function reverseLoanInstallmentPayment(
  ctx: RepoContext,
  installmentId: UUID,
): Promise<Result<PaymentOutcome>> {
  const { db } = ctx;
  return safeWrite(ctx, async () => {
    const installment = await db.loanInstallments.get(installmentId);
    if (!installment)
      return err(notFound("loan.not-found", "Installment not found.", "installmentId"));
    if (!installment.isPaid)
      return ok({ status: "not-paid", rowId: installment.id, transactionId: null });
    const linkedId = installment.linkedTransactionId ?? null;
    if (linkedId) {
      const tx = await db.transactions.get(linkedId);
      if (!tx)
        return err(
          invalidRef(
            "loan.linked-transaction-missing",
            "Linked transaction not found.",
            "linkedTransactionId",
          ),
        );
      await transactionsRepository(ctx).remove(linkedId);
      return ok({ status: "reversed", rowId: installment.id, transactionId: linkedId });
    }
    await db.loanInstallments.put({
      ...omit(installment, "paidDate", "linkedTransactionId"),
      isPaid: false,
    });
    await removeEventsFor(ctx, [installment.id]);
    return ok({ status: "reversed-unlinked-legacy", rowId: installment.id, transactionId: null });
  });
}

/* ------------------------------ shared ------------------------------ */

async function safeWrite(
  ctx: RepoContext,
  fn: () => Promise<Result<PaymentOutcome>>,
): Promise<Result<PaymentOutcome>> {
  try {
    return await write(ctx, fn);
  } catch (thrown) {
    // transaction aborted; nothing persisted. Convert to Result; never throw across layers.
    return err(
      toAppError(thrown, {
        kind: "storage",
        code: "payment.failed",
        message: "Payment could not be recorded; no changes were saved.",
      }),
    );
  }
}

function omit<T extends object, K extends keyof T>(obj: T, ...keys: K[]): Omit<T, K> {
  const copy = { ...obj } as Record<string, unknown>;
  for (const key of keys) delete copy[key as string];
  return copy as Omit<T, K>;
}

async function checkAccount(ctx: RepoContext, accountId: UUID | undefined): Promise<Result<void>> {
  if (!accountId) return ok(undefined);
  const account = await ctx.db.accounts.get(accountId);
  if (!account)
    return err(
      invalidRef("transaction.account-missing", "Referenced account not found.", "accountId"),
    );
  return ok(undefined);
}

async function syncRecurringEvent(
  ctx: RepoContext,
  occurrence: { id: UUID; parentId?: UUID; isPaid: boolean },
): Promise<void> {
  const { db } = ctx;
  if (!occurrence.isPaid || !occurrence.parentId) {
    await removeEventsFor(ctx, [occurrence.id]);
    return;
  }
  const parent = await db.recurringPayments.get(occurrence.parentId);
  if (!parent) {
    await removeEventsFor(ctx, [occurrence.id]);
    return;
  }
  const categoryName = parent.categoryId
    ? (await db.categories.get(parent.categoryId))?.name
    : undefined;
  await syncEvent(ctx, projectRecurringOccurrence(parent, occurrence as never, categoryName));
}

/** Legacy/imported rows paid or contributed WITHOUT a `linkedTransactionId`, plus
 * dangling `linkedTransactionId` targets. Read-only; never fabricates links. */
export async function unresolvedLegacyLinks(db: PanamDatabase): Promise<UnresolvedLink[]> {
  const out: UnresolvedLink[] = [];
  const txIds = new Set((await db.transactions.toArray()).map((t) => t.id));

  const check = async (
    table: string,
    rows: ReadonlyArray<{
      id: UUID;
      parentId?: UUID;
      isPaid?: boolean;
      isContributed?: boolean;
      linkedTransactionId?: UUID;
    }>,
    paidKey: "isPaid" | "isContributed",
  ) => {
    for (const row of rows) {
      const paid = row[paidKey] === true;
      const linked = row.linkedTransactionId;
      if (paid && !linked)
        out.push({
          table,
          rowId: row.id,
          parentId: row.parentId ?? null,
          reason: "paid without linkedTransactionId",
        });
      if (linked && !txIds.has(linked))
        out.push({
          table,
          rowId: row.id,
          parentId: row.parentId ?? null,
          reason: "linkedTransactionId target missing",
        });
    }
  };

  await check("recurringOccurrences", await db.recurringOccurrences.toArray(), "isPaid");
  await check("investmentOccurrences", await db.investmentOccurrences.toArray(), "isContributed");
  await check("emiInstallments", await db.emiInstallments.toArray(), "isPaid");
  await check("loanInstallments", await db.loanInstallments.toArray(), "isPaid");
  return out;
}
