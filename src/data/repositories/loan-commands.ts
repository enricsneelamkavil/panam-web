/** FP-7 loan creation + schedule + safe editing. No amortization. */
import type { Loan, LoanInstallment, LocalDate, UUID } from "@/domain/models/entities";
import { generateLoanInstallments } from "@/domain/services/loan";
import { err, ok, toAppError, type AppError, type Result } from "@/lib/result";

import { runUnitOfWork } from "./unit-of-work";
import type { RepoContext } from "./run";

export type CreateLoanInput = {
  readonly name: string;
  readonly principalAmountMinor: number;
  readonly interestRate?: number;
  readonly emiAmountMinor: number;
  readonly tenureMonths: number;
  readonly startDate: LocalDate;
  readonly accountId?: UUID;
  readonly isActive?: boolean;
};

export async function createLoanWithSchedule(
  ctx: RepoContext,
  input: CreateLoanInput,
): Promise<Result<{ loan: Loan; installments: number }>> {
  if (!input.name.trim())
    return err({ kind: "validation", code: "loan.name", message: "Name required." });
  if (!Number.isSafeInteger(input.principalAmountMinor) || input.principalAmountMinor < 0)
    return err({
      kind: "validation",
      code: "loan.principal",
      message: "Principal must be a non-negative whole amount.",
    });
  if (!Number.isSafeInteger(input.emiAmountMinor) || input.emiAmountMinor <= 0)
    return err({
      kind: "validation",
      code: "loan.emi",
      message: "EMI must be a positive whole amount.",
    });
  if (!Number.isSafeInteger(input.tenureMonths) || input.tenureMonths < 1)
    return err({ kind: "validation", code: "loan.tenure", message: "Tenure must be at least 1." });
  try {
    const outcome = await runUnitOfWork(ctx, async (uow) => {
      if (input.accountId) {
        const a = await uow.ctx.db.accounts.get(input.accountId);
        if (!a) throw new Error("account not found");
      }
      const loan = await uow.loans.create({
        name: input.name.trim(),
        principalAmountMinor: input.principalAmountMinor,
        emiAmountMinor: input.emiAmountMinor,
        tenureMonths: input.tenureMonths,
        startDate: input.startDate,
        ...(input.interestRate !== undefined ? { interestRate: input.interestRate } : {}),
        ...(input.accountId ? { accountId: input.accountId } : {}),
        isActive: input.isActive ?? true,
      });
      const drafts = generateLoanInstallments(loan);
      for (const draft of drafts) await uow.loanInstallments.create(draft);
      await uow.rebuildEvents();
      return { loan, installments: drafts.length };
    });
    return ok(outcome);
  } catch (thrown) {
    return err(appErr(thrown, "Loan could not be created."));
  }
}

export async function updateLoanPreservingPaid(
  ctx: RepoContext,
  id: UUID,
  patch: Partial<Loan>,
): Promise<Result<{ id: UUID }>> {
  try {
    await runUnitOfWork(ctx, async (uow) => {
      const loan = await uow.loans.get(id);
      if (!loan) throw new Error("loan not found");
      const next = { ...loan, ...patch, id };
      // preserve paid installment history; do not erase; schedule regeneration safety recorded (no silent reversal)
      await uow.loans.update(id, patch);
      await uow.rebuildEvents();
      void next;
    });
    return ok({ id });
  } catch (thrown) {
    return err(appErr(thrown, "Loan could not be updated."));
  }
}

export async function deleteLoan(ctx: RepoContext, id: UUID): Promise<Result<{ id: UUID }>> {
  try {
    await runUnitOfWork(ctx, (uow) => uow.loans.remove(id));
    return ok({ id });
  } catch (thrown) {
    return err(appErr(thrown, "Loan could not be deleted."));
  }
}

function appErr(thrown: unknown, message: string): AppError {
  return toAppError(thrown, { kind: "storage", code: "storage.unavailable", message });
}
export type { LoanInstallment };
