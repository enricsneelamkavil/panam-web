import { z } from "zod";

import { acquisitionGrossMinor } from "@/domain/investment-decimal";
import {
  investmentAcquisitionSchema,
  investmentEvidenceDateSchema,
  investmentPaiseSchema,
} from "./investment-acquisition";
import type { RepoContext } from "./repositories/run";
import { runUnitOfWork } from "./repositories/unit-of-work";
import { sortedStringify } from "./backup/json";
import { validateDistributionEvidence } from "@/domain/services/investment-distributions";
import { acquisitionCostMinor } from "@/domain/services/investment-lots";
import type {
  DistributionKind,
  DistributionProceeds,
  Investment,
  InvestmentDistribution,
  InvestmentLot,
  Paise,
  Transaction,
} from "@/domain/models/entities";
import { err, ok, toAppError, validationError, type Result } from "@/lib/result";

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
  sourceEvidence: z.string().min(1).exactOptional(),
  kind: distributionKindSchema,
  grossAmountMinor: investmentPaiseSchema,
  withheldAmountMinor: investmentPaiseSchema.optional(),
  netAmountMinor: investmentPaiseSchema,
  proceeds: distributionProceedsSchema,
  reinvestment: distributionReinvestmentSchema.optional(),
});

export { validateDistributionEvidence } from "@/domain/services/investment-distributions";

export function normalizeDistributionEvidence(input: {
  id: string;
  investmentId: string;
  occurredOn: string;
  sourceEvidence?: string;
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
  if (input.sourceEvidence !== undefined) parsed.sourceEvidence = input.sourceEvidence;
  if (input.withheldAmountMinor !== undefined)
    parsed.withheldAmountMinor = input.withheldAmountMinor;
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

export function distributionSourceEvidence(
  recorded: InvestmentDistribution,
): InvestmentDistribution {
  const {
    id,
    investmentId,
    occurredOn,
    sourceEvidence,
    kind,
    grossAmountMinor,
    withheldAmountMinor,
    netAmountMinor,
    proceeds,
    reinvestment,
  } = recorded;
  return {
    id,
    investmentId,
    occurredOn,
    ...(sourceEvidence === undefined ? {} : { sourceEvidence }),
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
  investments: readonly Pick<Investment, "id" | "acquisition" | "distributions" | "deletedAt">[];
};

export function distributionLinksError(rows: DistributionLinkRows): string | undefined {
  const transactions = new Map(rows.transactions.map((tx) => [tx.id, tx]));
  const distributionIds = new Set<string>();
  const postedPayments = new Set<string>();
  for (const holding of rows.investments) {
    const distributions = new Map(
      holding.distributions?.map((distribution) => [distribution.id, distribution]),
    );
    const origins = new Set<string>();
    for (const lot of holding.acquisition?.lots ?? []) {
      if (!lot.reinvestmentFrom) continue;
      const distribution = distributions.get(lot.reinvestmentFrom);
      if (
        !distribution ||
        origins.has(distribution.id) ||
        !matchesReinvestmentLot(distribution, lot)
      )
        return "A reinvestment lot must match its originating distribution once.";
      origins.add(distribution.id);
    }
    for (const dist of holding.distributions ?? []) {
      if (distributionIds.has(dist.id)) return "A distribution ID can only be used once.";
      distributionIds.add(dist.id);
      if (dist.proceeds.kind === "historical") continue;
      const transactionId = dist.proceeds.transactionId!;
      if (postedPayments.has(transactionId)) return "A distribution payment can only be used once.";
      postedPayments.add(transactionId);
      const tx = transactions.get(transactionId);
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

function isUnlinkedDistributionPayment(tx: Transaction | undefined): tx is Transaction {
  return (
    tx !== undefined &&
    tx.deletedAt === undefined &&
    !tx.investmentDistribution &&
    !tx.investmentPurchase &&
    !tx.investmentDisposal &&
    !tx.isSplit &&
    !tx.paidByPersonId &&
    !tx.toAccountId &&
    !tx.isLendingRepayment &&
    !tx.isCardPaymentSettlement &&
    !tx.refundedTransactionId &&
    !tx.additionalPaymentMethods?.length
  );
}

export function compatibleDistributionCredit(
  tx: Transaction | undefined,
  accountId: string,
  amountMinor: Paise,
  occurredOn: string,
): boolean {
  return (
    isUnlinkedDistributionPayment(tx) &&
    tx.type === "income" &&
    tx.accountId === accountId &&
    tx.amountMinor === amountMinor &&
    tx.localDate === occurredOn
  );
}

export function compatibleDistributionDebit(
  tx: Transaction | undefined,
  accountId: string,
  amountMinor: Paise,
  occurredOn: string,
): boolean {
  return (
    isUnlinkedDistributionPayment(tx) &&
    (tx.type === "expense" || tx.type === "taxAndFee") &&
    tx.accountId === accountId &&
    tx.amountMinor === amountMinor &&
    tx.localDate === occurredOn
  );
}

export function attachExistingDistributionPayment(
  payment: Transaction,
  distribution: InvestmentDistribution,
): Result<Transaction> {
  const { proceeds, kind, netAmountMinor, occurredOn } = distribution;
  const compatible =
    kind === "cashDividend" ? compatibleDistributionCredit : compatibleDistributionDebit;
  if (
    proceeds.kind !== "linked" ||
    !proceeds.accountId ||
    payment.id !== proceeds.transactionId ||
    !compatible(payment, proceeds.accountId, netAmountMinor, occurredOn)
  )
    return err(
      validationError(
        "investment.distribution-link",
        "Choose an eligible existing transaction with the exact amount and date.",
      ),
    );
  return ok({
    ...payment,
    investmentDistribution: {
      investmentId: distribution.investmentId,
      distributionId: distribution.id,
    },
  });
}

export function eligibleDistributionAccount(
  account: { type: string; deletedAt?: number } | null | undefined,
): boolean {
  return (
    account !== null &&
    account !== undefined &&
    account.deletedAt === undefined &&
    (account.type === "bank" || account.type === "cash" || account.type === "wallet")
  );
}

export function sameDistributionCredit(before: Transaction, after: Transaction): boolean {
  return (
    before.amountMinor === after.amountMinor &&
    before.accountId === after.accountId &&
    before.localDate === after.localDate &&
    before.occurredAt === after.occurredAt &&
    before.investmentDistribution?.distributionId ===
      after.investmentDistribution?.distributionId &&
    before.investmentDistribution?.investmentId === after.investmentDistribution?.investmentId
  );
}

export function sameDistributionDebit(before: Transaction, after: Transaction): boolean {
  return (
    before.amountMinor === after.amountMinor &&
    before.accountId === after.accountId &&
    before.localDate === after.localDate &&
    before.occurredAt === after.occurredAt &&
    before.investmentDistribution?.distributionId ===
      after.investmentDistribution?.distributionId &&
    before.investmentDistribution?.investmentId === after.investmentDistribution?.investmentId
  );
}

export function preservesDistributionCredit(
  before: Transaction,
  after: Transaction | null,
): boolean {
  if (!before.investmentDistribution) return true;
  if (!after || !after.investmentDistribution) return false;
  return sameDistributionCredit(before, after);
}

export function preservesDistributionEvidence(
  before: { distributions?: readonly InvestmentDistribution[]; deletedAt?: number },
  after: { distributions?: readonly InvestmentDistribution[]; deletedAt?: number } | null,
): boolean {
  return (before.distributions ?? []).every((distribution, index) =>
    after === null
      ? !distribution.proceeds.transactionId
      : sortedStringify(after.distributions?.[index]) === sortedStringify(distribution),
  );
}

async function readDistributionLinks(db: RepoContext["db"]) {
  const [accounts, investments, transactions] = await Promise.all([
    db.accounts.toArray(),
    db.investments.toArray(),
    db.transactions.toArray(),
  ]);
  return {
    accounts: accounts.map(({ id, type }: { id: string; type: string }) => ({ id, type })),
    investments,
    transactions: transactions.map(
      ({
        id,
        type,
        amountMinor,
        accountId,
      }: {
        id: string;
        type: string;
        amountMinor: number;
        accountId?: string;
      }) => ({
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
        throw validationError(
          "investment.distribution-replay",
          "This distribution ID is already in use.",
        );
      }
      const distribution = await uow.investments.appendDistribution(evidence);
      if (confirmedPreview && sortedStringify(distribution) !== sortedStringify(confirmedPreview)) {
        throw validationError(
          "investment.distribution-preview",
          "The holding changed. Review the updated distribution preview.",
        );
      }
      if (evidence.reinvestment !== undefined) {
        const acquisition = appendReinvestmentAcquisition(holding, evidence);
        if (!acquisition.ok) throw acquisition.error;
        await uow.investments.update(evidence.investmentId, { acquisition: acquisition.value });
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

/** Create the acquisition behind a direct reinvestment, retaining its exact net basis. */
export function appendReinvestmentAcquisition(
  holding: Pick<Investment, "acquisition">,
  evidence: InvestmentDistribution,
) {
  const reinvestment = evidence.reinvestment;
  if (!reinvestment)
    return err(
      validationError(
        "investment.reinvestment-missing",
        "A reinvestment distribution requires reinvestment evidence.",
      ),
    );
  const calculated = acquisitionGrossMinor(reinvestment.quantity, reinvestment.unitPriceDecimal);
  if (!calculated.ok) return calculated;

  const lot: InvestmentLot = {
    id: reinvestment.lotId,
    acquiredOn: reinvestment.acquiredOn,
    quantity: reinvestment.quantity,
    unitPriceDecimal: reinvestment.unitPriceDecimal,
    purchase: { kind: "historical" },
    reinvestmentFrom: evidence.id,
    directCharges: { complete: true, items: [] },
    grossAmountMinor: reinvestment.costMinor,
    ...(calculated.value === reinvestment.costMinor
      ? {}
      : { confirmedGrossAmountMinor: reinvestment.costMinor }),
  };
  const acquisition = {
    lots: [...(holding.acquisition?.lots ?? []), lot],
    quantityComplete: holding.acquisition?.quantityComplete ?? false,
    costComplete: holding.acquisition?.costComplete === true,
  };
  const valid = investmentAcquisitionSchema.safeParse(acquisition);
  return valid.success
    ? ok(acquisition)
    : err(
        validationError(
          "investment.reinvestment-acquisition",
          valid.error.issues[0]?.message ?? "The reinvestment acquisition lot is invalid.",
        ),
      );
}

/** The original acquisition remains on its holding while paired transfers move its position. */
export function matchesReinvestmentLot(distribution: InvestmentDistribution, lot: InvestmentLot) {
  const evidence = distribution.reinvestment;
  const cost = acquisitionCostMinor(lot);
  return (
    evidence !== undefined &&
    lot.reinvestmentFrom === distribution.id &&
    lot.id === evidence.lotId &&
    lot.purchase?.kind === "historical" &&
    lot.quantity === evidence.quantity &&
    lot.unitPriceDecimal === evidence.unitPriceDecimal &&
    lot.acquiredOn === evidence.acquiredOn &&
    cost.ok &&
    cost.value === evidence.costMinor
  );
}
