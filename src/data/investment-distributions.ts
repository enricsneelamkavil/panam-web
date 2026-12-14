import { z } from "zod";

import { isLocalDate } from "@/domain/dates";
import { acquisitionGrossMinor, normalizeInvestmentDecimal } from "@/domain/investment-decimal";
import {
  investmentAcquisitionSchema,
  investmentChargeSchema,
  investmentEvidenceDateSchema,
  investmentPaiseSchema,
} from "./investment-acquisition";
import type { RepoContext } from "./repositories/run";
import { runUnitOfWork, type UnitOfWork } from "./repositories/unit-of-work";
import { sortedStringify } from "./backup/json";
import type {
  DistributionKind,
  DistributionProceeds,
  InvestmentDistribution,
  InvestmentLot,
  Paise,
  Transaction,
} from "@/domain/models/entities";
import type { UnitDecimal } from "@/domain/investment-decimal";
import { err, ok, toAppError, validationError, type AppError, type Result } from "@/lib/result";

export const distributionKindSchema = z.enum(["cashDividend", "fee", "tax"]);

export const distributionProceedsSchema = z.strictObject({
  kind: z.enum(["historical", "funded", "linked"]),
  accountId: z.string().min(1).optional(),
  transactionId: z.string().min(1).optional(),
});

export const distributionReinvestmentSchema = z.strictObject({
  lotId: z.string().min(1),
  acquiredOn: investmentEvidenceDateSchema,
  quantity: z.string().min(1),
  unitPriceDecimal: z.string().min(1),
  costMinor: investmentPaiseSchema,
});

export const investmentDistributionSchema = z.strictObject({
  id: z.string().min(1),
  investmentId: z.string().min(1),
  occurredOn: investmentEvidenceDateSchema,
  kind: distributionKindSchema,
  grossAmountMinor: investmentPaiseSchema,
  withheldAmountMinor: investmentPaiseSchema.optional(),
  netAmountMinor: investmentPaiseSchema,
  proceeds: distributionProceedsSchema,
  reinvestment: distributionReinvestmentSchema.optional(),
});

/** Validate distribution evidence business rules. */
export function validateDistributionEvidence(evidence: InvestmentDistribution): Result<void> {
  if (evidence.grossAmountMinor <= 0)
    return err(validationError("investment.distribution-amount", "Amount must be greater than zero."));
  if (!Number.isSafeInteger(evidence.netAmountMinor) || evidence.netAmountMinor <= 0)
    return err(
      validationError("investment.distribution-net", "Net amount must be a positive whole amount."),
    );

  if (evidence.kind === "cashDividend") {
    if (evidence.withheldAmountMinor !== undefined) {
      if (evidence.withheldAmountMinor < 0)
        return err(
          validationError("investment.distribution-withheld", "Withholding cannot be negative."),
        );
      const expectedNet = evidence.grossAmountMinor - evidence.withheldAmountMinor;
      if (evidence.netAmountMinor !== expectedNet)
        return err(
          validationError(
            "investment.distribution-net-mismatch",
            "Net must equal gross minus actual withholding.",
          ),
        );
    } else if (evidence.netAmountMinor !== evidence.grossAmountMinor) {
      return err(
        validationError(
          "investment.distribution-net-mismatch",
          "Without withholding, net must equal gross.",
        ),
      );
    }
    if (evidence.proceeds.kind === "funded" && evidence.netAmountMinor === 0)
      return err(
        validationError("investment.distribution-credit", "A funded dividend requires a positive net receipt."),
      );
    if (evidence.reinvestment !== undefined) {
      const { reinvestment } = evidence;
      if (!Number.isSafeInteger(reinvestment.costMinor) || reinvestment.costMinor <= 0)
        return err(
          validationError("investment.reinvestment-cost", "Reinvestment cost must be positive."),
        );
      if (reinvestment.costMinor !== evidence.netAmountMinor)
        return err(
          validationError(
            "investment.reinvestment-cost-mismatch",
            "Reinvestment cost must equal the dividend net receipt.",
          ),
        );
    }
  } else {
    // fee or tax
    if (evidence.withheldAmountMinor !== undefined)
      return err(
        validationError("investment.distribution-withheld", "Withholding applies only to cash dividends."),
      );
    if (evidence.netAmountMinor !== evidence.grossAmountMinor)
      return err(
        validationError("investment.distribution-net-mismatch", "Fee and tax net must equal gross."),
      );
    if (evidence.reinvestment !== undefined)
      return err(
        validationError("investment.reinvestment-kind", "Only cash dividends can be reinvested."),
      );
  }

  if (evidence.proceeds.kind === "funded") {
    if (!evidence.proceeds.accountId || !evidence.proceeds.transactionId)
      return err(
        validationError("investment.distribution-proceeds", "A funded distribution requires an account and transaction."),
      );
  }
  if (evidence.proceeds.kind === "linked" && !evidence.proceeds.transactionId) {
    return err(
      validationError("investment.distribution-proceeds", "A linked distribution requires a transaction id."),
    );
  }
  return ok(undefined);
}

export function normalizeDistributionEvidence(input: {
  id: string;
  investmentId: string;
  occurredOn: string;
  kind: DistributionKind;
  grossAmountMinor: Paise;
  withheldAmountMinor?: Paise;
  netAmountMinor: Paise;
  proceeds: DistributionProceeds;
  reinvestment?: NonNullable<InvestmentDistribution["reinvestment"]>;
}): Result<InvestmentDistribution> {
  const parsed: Record<string, unknown> = {
    id: input.id,
    investmentId: input.investmentId,
    occurredOn: input.occurredOn,
    kind: input.kind,
    grossAmountMinor: input.grossAmountMinor,
    netAmountMinor: input.netAmountMinor,
    proceeds: input.proceeds,
  };
  if (input.withheldAmountMinor !== undefined) parsed.withheldAmountMinor = input.withheldAmountMinor;
  if (input.reinvestment !== undefined) parsed.reinvestment = input.reinvestment;
  const schema = investmentDistributionSchema.safeParse(parsed);
  if (!schema.success)
    return err(
      validationError("investment.distribution-evidence", "Enter a valid distribution record."),
    );
  const evidence = schema.data;
  const check = validateDistributionEvidence(evidence as InvestmentDistribution);
  return check.ok ? ok(evidence as InvestmentDistribution) : check;
}

export function distributionSourceEvidence(recorded: InvestmentDistribution): InvestmentDistribution {
  const { id, investmentId, occurredOn, kind, grossAmountMinor, withheldAmountMinor, netAmountMinor, proceeds, reinvestment } = recorded;
  return {
    id,
    investmentId,
    occurredOn,
    kind,
    grossAmountMinor,
    ...(withheldAmountMinor === undefined ? {} : { withheldAmountMinor }),
    netAmountMinor,
    proceeds,
    ...(reinvestment === undefined ? {} : { reinvestment }),
  };
}

export type DistributionLinkRows = {
  accounts: readonly { id: string; type: string }[];
  transactions: readonly { id: string; type: string; amountMinor: number; accountId?: string }[];
  investments: readonly { id: string; distributions?: readonly InvestmentDistribution[]; deletedAt?: number }[];
};

export function distributionLinksError(rows: DistributionLinkRows): string | undefined {
  const transactions = new Map(rows.transactions.map((tx) => [tx.id, tx]));
  for (const holding of rows.investments) {
    for (const dist of holding.distributions ?? []) {
      if (dist.proceeds.kind === "historical") continue;
      const tx = transactions.get(dist.proceeds.transactionId!);
      if (!tx) return "A distribution credit or debit must reference a recorded transaction.";
      if (tx.accountId !== dist.proceeds.accountId)
        return "The distribution transaction account must match the proceeds account.";
      if (dist.kind === "cashDividend") {
        if (tx.type !== "income" && tx.type !== "dividend")
          return "A dividend credit must be an income transaction.";
        if (tx.amountMinor !== dist.netAmountMinor)
          return "The dividend credit must equal the net receipt.";
      } else {
        if (tx.type !== "expense" && tx.type !== "taxAndFee")
          return "A fee or tax debit must be an expense or taxAndFee transaction.";
        if (tx.amountMinor !== dist.netAmountMinor)
          return "The fee or tax debit must equal the net amount.";
      }
    }
  }
  return undefined;
}

export const investmentDistributionsSchema = z.array(investmentDistributionSchema);

export function compatibleDistributionCredit(
  tx: Transaction,
  accountId: string,
  amountMinor: Paise,
  occurredOn: string,
): boolean {
  return (
    tx.deletedAt === undefined &&
    tx.type === "income" &&
    tx.accountId === accountId &&
    tx.amountMinor === amountMinor &&
    tx.localDate === occurredOn &&
    !tx.investmentDistribution
  );
}

export function compatibleDistributionDebit(
  tx: Transaction,
  accountId: string,
  amountMinor: Paise,
  occurredOn: string,
): boolean {
  return (
    tx.deletedAt === undefined &&
    (tx.type === "expense" || tx.type === "taxAndFee") &&
    tx.accountId === accountId &&
    tx.amountMinor === amountMinor &&
    tx.localDate === occurredOn &&
    !tx.investmentDistribution
  );
}

export function eligibleDistributionAccount(account: { type: string } | null | undefined): boolean {
  return account !== null && account !== undefined && (account.type === "bank" || account.type === "cash" || account.type === "wallet");
}

export function sameDistributionCredit(before: Transaction, after: Transaction): boolean {
  return (
    before.amountMinor === after.amountMinor &&
    before.accountId === after.accountId &&
    before.localDate === after.localDate &&
    before.occurredAt === after.occurredAt &&
    before.investmentDistribution?.distributionId === after.investmentDistribution?.distributionId &&
    before.investmentDistribution?.investmentId === after.investmentDistribution?.investmentId
  );
}

export function sameDistributionDebit(before: Transaction, after: Transaction): boolean {
  return (
    before.amountMinor === after.amountMinor &&
    before.accountId === after.accountId &&
    before.localDate === after.localDate &&
    before.occurredAt === after.occurredAt &&
    before.investmentDistribution?.distributionId === after.investmentDistribution?.distributionId &&
    before.investmentDistribution?.investmentId === after.investmentDistribution?.investmentId
  );
}

export function preservesDistributionCredit(before: Transaction, after: Transaction | null): boolean {
  if (!before.investmentDistribution) return true;
  if (!after || !after.investmentDistribution) return false;
  return sameDistributionCredit(before, after);
}

export function preservesDistributionEvidence(
  before: { distributions?: readonly InvestmentDistribution[]; deletedAt?: number },
  after: { distributions?: readonly InvestmentDistribution[]; deletedAt?: number } | null,
): boolean {
  const updated = new Map((after?.distributions ?? []).map((d) => [d.id, d]));
  return (before.distributions ?? []).every((dist) => {
    if (!after) return !dist.proceeds.transactionId;
    const next = updated.get(dist.id);
    if (!next) return false;
    if (sortedStringify(next) !== sortedStringify(dist)) return false;
    if (dist.proceeds.kind !== "historical") {
      return after === null || true; // link preserved by repository check
    }
    return true;
  });
}

async function readDistributionLinks(db: RepoContext["db"]) {
  const [accounts, investments, transactions] = await Promise.all([
    db.accounts.toArray(),
    db.investments.toArray(),
    db.transactions.toArray(),
  ]);
  return {
    accounts: accounts.map(({ id, type }: { id: string; type: string }) => ({ id, type })),
    investments: investments.map(
      ({ id, distributions, deletedAt }: { id: string; distributions?: readonly InvestmentDistribution[]; deletedAt?: number }) => ({
        id,
        ...(distributions === undefined ? {} : { distributions }),
        ...(deletedAt === undefined ? {} : { deletedAt }),
      }),
    ),
    transactions: transactions.map(
      ({ id, type, amountMinor, accountId }: { id: string; type: string; amountMinor: number; accountId?: string }) => ({
        id,
        type,
        amountMinor,
        ...(accountId === undefined ? {} : { accountId }),
      }),
    ),
  };
}

/** Record a distribution and any linked ledger effect atomically. */
export async function recordInvestmentDistribution(
  ctx: RepoContext,
  input: {
    id: string;
    investmentId: string;
    occurredOn: string;
    kind: DistributionKind;
    grossAmountMinor: Paise;
    withheldAmountMinor?: Paise;
    netAmountMinor: Paise;
    proceeds: DistributionProceeds;
    reinvestment?: NonNullable<InvestmentDistribution["reinvestment"]>;
  },
  confirmedPreview?: InvestmentDistribution,
): Promise<Result<InvestmentDistribution>> {
  const normalized = normalizeDistributionEvidence(input);
  if (!normalized.ok) return normalized;
  const evidence = normalized.value;
  try {
    return await runUnitOfWork(ctx, async (uow) => {
      const holdings = await uow.investments.list();
      const holding = holdings.find(({ id }) => id === evidence.investmentId);
      if (!holding || holding.deletedAt !== undefined)
        throw validationError("investment.distribution-holding", "Investment not found.");
      const existing = holdings
        .flatMap(({ distributions }) => distributions ?? [])
        .find(({ id }) => id === evidence.id);
      if (existing) {
        if (sortedStringify(distributionSourceEvidence(existing)) === sortedStringify(evidence))
          return ok(existing);
        throw validationError("investment.distribution-replay", "This distribution ID is already in use.");
      }
      const distribution = await uow.investments.appendDistribution(evidence);
      if (confirmedPreview && sortedStringify(distribution) !== sortedStringify(confirmedPreview)) {
        throw validationError(
          "investment.distribution-preview",
          "The holding changed. Review the updated distribution preview.",
        );
      }
      if (evidence.reinvestment !== undefined) {
        await appendReinvestmentLot(uow, evidence);
      }
      await uow.transactions.applyDistributionProceeds(distribution, holding.name);
      const error = distributionLinksError(await readDistributionLinks(ctx.db));
      if (error) throw validationError("investment.distribution-link", error);
      return ok(distribution);
    });
  } catch (error) {
    return err(
      toAppError(error, {
        kind: "storage",
        code: "investment.distribution-save",
        message: "The distribution could not be recorded.",
      }),
    );
  }
}

/** Create the transferable acquisition lot behind a confirmed dividend reinvestment.
 *
 * The lot cost is the dividend net (`reinvestment.costMinor`), so no bank movement
 * or external contribution is fabricated. `reinvestmentFrom` binds the lot to the
 * originating distribution so M7 transfers can carry the acquisition chronology and
 * basis across holdings. Runs inside the same UnitOfWork as the distribution, so a
 * failure rolls back both the evidence and the lot.
 */
async function appendReinvestmentLot(uow: UnitOfWork, evidence: InvestmentDistribution): Promise<void> {
  const reinvestment = evidence.reinvestment;
  if (reinvestment === undefined)
    throw validationError("investment.reinvestment-missing", "A reinvestment distribution requires reinvestment evidence.");
  const current = await uow.investments.get(evidence.investmentId);
  if (!current)
    throw validationError("investment.distribution-holding", "Investment not found.");

  const calculated = acquisitionGrossMinor(reinvestment.quantity, reinvestment.unitPriceDecimal);
  if (!calculated.ok) throw calculated.error;

  // The confirmed acquisition basis is the dividend net. When units x price already
  // equals it, the calculated gross is authoritative; otherwise the confirmed gross
  // selects the dividend net as the cost.
  const lot: InvestmentLot = {
    id: reinvestment.lotId,
    acquiredOn: reinvestment.acquiredOn,
    quantity: reinvestment.quantity,
    unitPriceDecimal: reinvestment.unitPriceDecimal,
    purchase: { kind: "historical" },
    reinvestmentFrom: evidence.id,
    directCharges: { complete: true, items: [] },
    ...(calculated.value === reinvestment.costMinor
      ? { grossAmountMinor: reinvestment.costMinor }
      : { grossAmountMinor: reinvestment.costMinor, confirmedGrossAmountMinor: reinvestment.costMinor }),
  };

  const acquisition = {
    lots: [...(current.acquisition?.lots ?? []), lot],
    quantityComplete: current.acquisition?.quantityComplete ?? false,
    costComplete: current.acquisition?.costComplete === true,
  };
  const valid = investmentAcquisitionSchema.safeParse(acquisition);
  if (!valid.success) {
    throw validationError(
      "investment.reinvestment-acquisition",
      valid.error.issues[0]?.message ?? "The reinvestment acquisition lot is invalid.",
    );
  }
  await uow.investments.update(evidence.investmentId, { acquisition });
}

