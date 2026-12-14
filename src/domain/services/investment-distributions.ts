/**
 * Investment distributions — dividends, fees and taxes (MD04–MD06, M6).
 *
 * Distributions are append-only evidence on a holding. A cash dividend is
 * income; a fee or tax is an expense. Historical evidence carries no ledger
 * effect; funded distributions post a new transaction; linked distributions
 * reference an existing compatible transaction. Reinvestment adds a lot to the
 * holding's acquisition without fabricating bank movements.
 *
 * This layer is pure: it validates a single distribution's internal evidence
 * and replans a holding's distribution list. Cross-entity link validation lives
 * in the repository layer.
 */

import { err, ok, validationError, type Result } from "@/lib/result";
import type { Investment, InvestmentDistribution, Paise } from "../models/entities";

const fail = (code: string, message: string) =>
  err(validationError(`investment.distribution-${code}`, message));

function distributionTotal(rows: readonly InvestmentDistribution[]): { dividendsMinor: Paise; feesMinor: Paise; taxesMinor: Paise } {
  let dividends = 0;
  let fees = 0;
  let taxes = 0;
  for (const d of rows) {
    if (d.kind === "cashDividend") dividends += d.netAmountMinor;
    else if (d.kind === "fee") fees += d.netAmountMinor;
    else taxes += d.netAmountMinor;
  }
  return { dividendsMinor: dividends, feesMinor: fees, taxesMinor: taxes };
}

/** Replay all confirmed distributions on a holding, validating idempotency and internal evidence. */
export function replayDistributions(holding: Pick<Investment, "id" | "distributions" | "deletedAt">): Result<{
  totals: ReturnType<typeof distributionTotal>;
  ids: Set<string>;
}> {
  if (holding.deletedAt !== undefined)
    return fail("holding", "A holding with confirmed distributions cannot be deleted.");
  const ids = new Set<string>();
  for (const recorded of holding.distributions ?? []) {
    if (ids.has(recorded.id)) return fail("duplicate", "A distribution ID can only be used once.");
    ids.add(recorded.id);
    const check = validateDistributionEvidence(recorded);
    if (!check.ok) return check;
  }
  return ok({ totals: distributionTotal(holding.distributions ?? []), ids });
}

/** Validate a single distribution's internal evidence rules. */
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

/** Preview a new distribution against the current holding state. */
export function previewInvestmentDistribution(
  holding: Investment,
  evidence: InvestmentDistribution,
): Result<InvestmentDistribution> {
  const state = replayDistributions(holding);
  if (!state.ok) return state;
  if (state.value.ids.has(evidence.id))
    return fail("duplicate", "A distribution ID can only be used once.");
  const check = validateDistributionEvidence(evidence);
  if (!check.ok) return check;
  return ok(evidence);
}

/** Distribution summary for return reporting (independently identifiable components). */
export function distributionSummary(holding: Investment): {
  dividendsMinor: Paise;
  feesMinor: Paise;
  taxesMinor: Paise;
  distributionCount: number;
} | null {
  if (!holding.distributions?.length) return null;
  const totals = distributionTotal(holding.distributions);
  return {
    dividendsMinor: totals.dividendsMinor,
    feesMinor: totals.feesMinor,
    taxesMinor: totals.taxesMinor,
    distributionCount: holding.distributions.length,
  };
}
