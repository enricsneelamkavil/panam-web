/** FP-4 atomic EMI creation + schedule. Not Loans. */
import type { CreditCardEMI, LocalDate, UUID } from "@/domain/models/entities";
import { generateEmiInstallments } from "@/domain/services/emi";
import { err, ok, toAppError, type AppError, type Result } from "@/lib/result";

import { runUnitOfWork } from "./unit-of-work";
import type { RepoContext } from "./run";

export type CreateEmiInput = {
  readonly name: string;
  readonly accountId?: UUID;
  readonly principalAmountMinor: number;
  readonly monthlyAmountMinor: number;
  readonly tenureMonths: number;
  readonly startDate: LocalDate;
  readonly isActive?: boolean;
};

export async function createEmiWithSchedule(
  ctx: RepoContext,
  input: CreateEmiInput,
): Promise<Result<{ emi: CreditCardEMI; installments: number }>> {
  if (!input.name.trim())
    return err({ kind: "validation", code: "emi.name", message: "EMI name is required." });
  if (!Number.isSafeInteger(input.principalAmountMinor) || input.principalAmountMinor < 0)
    return err({
      kind: "validation",
      code: "emi.principal",
      message: "Principal must be a non-negative whole amount.",
    });
  if (!Number.isSafeInteger(input.monthlyAmountMinor) || input.monthlyAmountMinor <= 0)
    return err({
      kind: "validation",
      code: "emi.monthly",
      message: "Monthly amount must be a positive whole amount.",
    });
  if (!Number.isSafeInteger(input.tenureMonths) || input.tenureMonths < 1)
    return err({
      kind: "validation",
      code: "emi.tenure",
      message: "Tenure must be at least 1 month.",
    });

  try {
    const outcome = await runUnitOfWork(ctx, async (uow) => {
      if (input.accountId) {
        const card = await uow.ctx.db.accounts.get(input.accountId);
        if (!card || card.type !== "creditCard")
          throw new Error("EMI requires a credit-card account.");
      }
      const emi = await uow.creditCardEMIs.create({
        name: input.name.trim(),
        ...(input.accountId ? { accountId: input.accountId } : {}),
        principalAmountMinor: input.principalAmountMinor,
        monthlyAmountMinor: input.monthlyAmountMinor,
        tenureMonths: input.tenureMonths,
        startDate: input.startDate,
        isActive: input.isActive ?? true,
      });
      const drafts = generateEmiInstallments(emi);
      for (const draft of drafts) await uow.emiInstallments.create(draft);
      await uow.rebuildEvents();
      return { emi, installments: drafts.length };
    });
    return ok(outcome);
  } catch (thrown) {
    const appError: AppError = toAppError(thrown, {
      kind: "storage",
      code: "storage.unavailable",
      message: "EMI could not be created.",
    });
    return err(appError);
  }
}
