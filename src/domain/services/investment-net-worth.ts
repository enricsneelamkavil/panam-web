/**
 * Investment-inclusive net worth — MD11.
 *
 * Retains the existing account-based net worth (bank + cash + wallet − card debt)
 * and adds reliable investment market values without counting the same economic
 * asset twice. Where an investment is linked to an account, the account balance
 * may already include the holding's value; we cannot reliably determine this, so
 * such values are reported as uncertain rather than silently added or subtracted.
 *
 * Pure domain logic: no React, Dexie, or network.
 */

import { sumPaise, type Paise } from "../money";
import type { Investment, LocalDate } from "../models/entities";
import { netWorthBreakdown, type NetWorthBreakdown } from "./aggregation";
import {
  currentValuation,
  valuationConflictState,
  valuationSnapshot,
} from "./investment-valuation";
import { investmentMarketValue } from "./investment";

/** One holding's categorized current value. */
type HoldingValue =
  | { readonly kind: "reliable"; readonly marketValueMinor: Paise }
  | { readonly kind: "legacy"; readonly marketValueMinor: Paise }
  | { readonly kind: "none" };

function classifyHoldingValue(
  investment: Investment,
  today: LocalDate,
): HoldingValue {
  const marketValue = investmentMarketValue(investment, today);
  if (marketValue === undefined) return { kind: "none" };
  const confirmed = currentValuation(investment, today);
  if (confirmed) return { kind: "reliable", marketValueMinor: marketValue };
  // No confirmed dated valuation; the value (if any) is a legacy snapshot only.
  const snapshot = valuationSnapshot(investment, today);
  if (snapshot.currentValueMinor !== undefined && snapshot.currentValueMinor > 0) {
    return { kind: "legacy", marketValueMinor: snapshot.currentValueMinor };
  }
  return { kind: "none" };
}

/** Result of the investment-inclusive net worth calculation. */
export type InvestmentInclusiveNetWorth = {
  /** Existing account-based net worth (D-08): available − card outstanding. */
  readonly accountBasedMinor: Paise;
  /** Reliable investment market values with no account overlap risk. */
  readonly reliableInvestmentValueMinor: Paise;
  /** Confirmed overlap already reflected in account balances (subtracted). */
  readonly overlapAdjustmentMinor: Paise;
  /** investmentInclusiveMinor = accountBased + reliable − overlapAdjustment. */
  readonly investmentInclusiveMinor: Paise;
  /** Investment value we cannot reliably attribute (account-linked or legacy-only). */
  readonly uncertainInvestmentValueMinor: Paise;
  /** True when at least one holding lacks any current value evidence. */
  readonly incompleteValuation: boolean;
  /** True when at least one holding has an unresolved same-date valuation conflict. */
  readonly conflictingValuation: boolean;
  /** Underlying account-based breakdown, preserved for callers. */
  readonly accountBased: NetWorthBreakdown;
};

/**
 * Compute investment-inclusive net worth without double-counting financial assets.
 *
 * - Account-based net worth is computed unchanged via `netWorthBreakdown`.
 * - Investments without a linked account have no overlap risk; their reliable
 *   market value is added.
 * - Investments linked to an account may already be reflected in that account's
 *   balance; their value is reported as uncertain, not added or subtracted.
 * - Legacy snapshots without a confirmed date are uncertain, not reliable.
 * - Holdings with no value at all make the result incomplete.
 * - Unresolved same-date valuation conflicts make the result conflicting.
 */
export function investmentInclusiveNetWorth(
  accounts: readonly import("../models/entities").Account[],
  investments: readonly Investment[],
  today: LocalDate,
): InvestmentInclusiveNetWorth {
  const accountBased = netWorthBreakdown(accounts);

  let reliableInvestmentValueMinor = 0;
  let uncertainInvestmentValueMinor = 0;
  let incompleteValuation = false;
  let conflictingValuation = false;

  for (const investment of investments) {
    const conflict = valuationConflictState(investment, today);
    if (conflict.kind === "unresolved") {
      conflictingValuation = true;
    }

    const classified = classifyHoldingValue(investment, today);
    if (classified.kind === "none") {
      incompleteValuation = true;
      continue;
    }

    if (investment.accountId !== undefined) {
      // Linked to an account: overlap with the account balance cannot be
      // reliably determined. Report as uncertain, never silently add/subtract.
      uncertainInvestmentValueMinor += classified.marketValueMinor;
    } else {
      // No linked account: no overlap risk. Add reliable values only.
      if (classified.kind === "reliable") {
        reliableInvestmentValueMinor += classified.marketValueMinor;
      } else {
        // Legacy snapshot only: uncertain, not reliable.
        uncertainInvestmentValueMinor += classified.marketValueMinor;
      }
    }
  }

  const overlapAdjustmentMinor = 0;
  const investmentInclusiveMinor =
    accountBased.netWorthMinor + reliableInvestmentValueMinor - overlapAdjustmentMinor;

  return {
    accountBasedMinor: accountBased.netWorthMinor,
    reliableInvestmentValueMinor: sumPaise([reliableInvestmentValueMinor]),
    overlapAdjustmentMinor,
    investmentInclusiveMinor,
    uncertainInvestmentValueMinor: sumPaise([uncertainInvestmentValueMinor]),
    incompleteValuation,
    conflictingValuation,
    accountBased,
  };
}
