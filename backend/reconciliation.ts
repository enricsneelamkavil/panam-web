/**
 * B4.4a — Transaction + statement reconciliation (no parallel reconciliation engine).
 *
 * Reuses B4.1 transaction-email `duplicates`, B4.2 `reconcileStatement` /
 * `approveLine`, `panam.transactions`, `panam.transaction_email_reviews`
 * (`reference_key`), `panam.statement_review_lines` (`fingerprint`), retained
 * post-deletion dedup evidence (B5.1a), `commitWorkspaceCommand`, `lockWorkspace`,
 * owner isolation, idempotency, ordered sync. Pure domain matching is in
 * `src/domain/import/statementReconciler.ts` + `matchRefund`.
 *
 * Never auto-merge on amount+date alone. Never silently overwrite. No balance
 * adjustments to hide discrepancies. No investment. No new parser. No new
 * specialized approval (existing card-payment / transfer / cashWithdrawal /
 * refund / lending / EMI workflows).
 */
import type { Pool } from "pg";

import { withOwner } from "./db";

export type ReconciliationClass =
  | "new-transaction"
  | "already-recorded"
  | "exact-source-duplicate"
  | "probable-financial-duplicate"
  | "ambiguous-match"
  | "balance-discrepancy"
  | "requires-specialized-workflow"
  | "successfully-reconciled";

export type ReconciliationMatch = {
  id: string;
  source:
    | "manual"
    | "bank-transaction-email"
    | "credit-card-transaction-email"
    | "bank-statement"
    | "credit-card-statement"
    | "previously-approved-import"
    | "previously-deleted-source"
    | "ledger";
  amountMinor: number;
  direction: "credit" | "debit";
  localDate: string;
  name: string;
  accountId: string | null;
  reference: string | null;
  imported: boolean;
  /** existing ledger transaction id when linkable. */
  transactionId: string | null;
  /** match strength; never auto-merge. */
  strength: "exact-source" | "reference" | "probable" | "amount-date-only";
};

const normalize = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");

/** specialized lines reusing existing workflows; not ordinary income/expense. */
export const SPECIALIZED_PATTERN =
  /\b(?:card\s+payment|payment\s+received|payment\s+thank|autopay|auto\s*debit|emi|instal+ment|transfer\s+to|transfer\s+from|self[- ]transfer|own\s+account|cash\s+withdrawal|atm\s+withdrawal|withdrawn\s+(?:at|from)\s+(?:an?\s+)?ATM|loan\s+repayment|lending\s+repayment|card\s+(?:bill\s+)?payment|payment\s+(?:received\s+)?(?:towards|for|on|to)\s+(?:your\s+|the\s+)?(?:credit\s+)?card)\b/i;
export function requiresSpecializedWorkflow(description: string): boolean {
  return SPECIALIZED_PATTERN.test(description);
}

export function reconciliationService(db: Pool) {
  /**
   * Cross-source reconciliation for one candidate. Owner-isolated. Explicit
   * confirmation required to LINK; never auto-merge; never silently overwrite.
   */
  async function reconcile(
    owner: string,
    candidate: {
      accountId: string | null;
      amountMinor: number;
      direction: "credit" | "debit";
      localDate: string;
      merchantName?: string | null;
      reference?: string | null;
      referenceKey?: string | null;
      fingerprint?: string | null;
      sourceId?: string | null;
      sourceKind?: string | null;
      description?: string | null;
    },
  ) {
    return withOwner(db, owner, async (client) => {
      const name = normalize(candidate.merchantName ?? "");
      const refKey = candidate.referenceKey ?? null;
      const fp = candidate.fingerprint ?? null;

      const matches: ReconciliationMatch[] = [];

      // --- exact source duplicate: same source identity retained (incl. after source deletion) ---
      if (refKey) {
        const exactEmail = await client.query<{
          transaction_id: string | null;
          message_id: string;
        }>(
          "SELECT transaction_id, message_id FROM panam.transaction_email_reviews WHERE reference_key=$1",
          [refKey],
        );
        for (const row of exactEmail.rows)
          matches.push({
            id: row.message_id,
            source: "previously-approved-import",
            amountMinor: candidate.amountMinor,
            direction: candidate.direction,
            localDate: candidate.localDate,
            name,
            accountId: candidate.accountId,
            reference: refKey,
            imported: row.transaction_id != null,
            transactionId: row.transaction_id,
            strength: "exact-source",
          });
      }
      if (fp) {
        const exactStatement = await client.query<{
          transaction_id: string | null;
          statement_id: string;
          source_deleted_at: Date | null;
        }>(
          `SELECT l.transaction_id, l.statement_id, s.source_deleted_at FROM panam.statement_review_lines l
           JOIN panam.statement_imports s ON s.owner_id=l.owner_id AND s.id=l.statement_id WHERE l.fingerprint=$1`,
          [fp],
        );
        for (const row of exactStatement.rows)
          matches.push({
            id: row.statement_id,
            source: row.source_deleted_at
              ? "previously-deleted-source"
              : "previously-approved-import",
            amountMinor: candidate.amountMinor,
            direction: candidate.direction,
            localDate: candidate.localDate,
            name,
            accountId: candidate.accountId,
            reference: fp,
            imported: row.transaction_id != null,
            transactionId: row.transaction_id,
            strength: "exact-source",
          });
      }

      // --- probable financial duplicate against shared ledger (account + amount + direction + date ±1 + merchant) ---
      const nearby =
        candidate.accountId && candidate.amountMinor > 0
          ? (
              await client.query<{
                id: string;
                amount_minor: string;
                local_date: string;
                name: string;
                account_id: string | null;
                to_account_id: string | null;
                type: string;
                imported: boolean;
                is_special: boolean;
              }>(
                `SELECT t.id, t.amount_minor::text, t.local_date::text, coalesce(nullif(t.merchant_name,''),nullif(t.note,''),t.type::text) name,
                 t.account_id, t.to_account_id, t.type::text,
                 EXISTS (SELECT 1 FROM panam.transaction_email_reviews r WHERE r.owner_id=t.owner_id AND r.transaction_id=t.id) AS imported,
                 (t.is_lending_repayment OR t.is_card_payment_settlement) AS is_special
               FROM panam.transactions t
               WHERE t.deleted_at_ms IS NULL AND t.amount_minor>0
                 AND (t.local_date BETWEEN $1::date-1 AND $1::date+1)
                 AND (t.account_id=$2 OR t.to_account_id=$2) AND t.amount_minor=$3
                 AND ((t.type IN ('income','refund','interest','dividend') AND $4::boolean) OR (t.type IN ('expense','taxAndFee') AND NOT $4::boolean)
                      OR t.type IN ('selfTransfer','cashWithdrawal'))
               ORDER BY t.local_date, t.id LIMIT 10`,
                [
                  candidate.localDate,
                  candidate.accountId,
                  candidate.amountMinor,
                  candidate.direction === "credit",
                ],
              )
            ).rows
          : [];
      for (const row of nearby) {
        const merchantMatch = name.length >= 2 && normalize(row.name) === name;
        // amount+date alone is NOT a merge; classify probable vs amount-date-only
        matches.push({
          id: row.id,
          source: row.imported ? "previously-approved-import" : "ledger",
          amountMinor: Number(row.amount_minor),
          direction: candidate.direction,
          localDate: row.local_date,
          name: row.name.slice(0, 150),
          accountId: row.account_id ?? row.to_account_id ?? null,
          reference: null,
          imported: row.imported,
          transactionId: row.id,
          strength: merchantMatch ? "probable" : "amount-date-only",
        });
      }

      // ambiguous account identity (multiple accounts same last-four) flagged by caller; accountId must be confirmed.
      const hasExactSource = matches.some((m) => m.strength === "exact-source");
      const hasProbable = matches.some((m) => m.strength === "probable");
      const hasAmountDateOnly = matches.some((m) => m.strength === "amount-date-only");
      const distinctExisting = new Set(
        matches.filter((m) => m.transactionId).map((m) => m.transactionId),
      ).size;
      const specialized = requiresSpecializedWorkflow(
        candidate.description ?? candidate.merchantName ?? "",
      );

      let classification: ReconciliationClass;
      if (specialized) classification = "requires-specialized-workflow";
      else if (hasExactSource) classification = "exact-source-duplicate";
      // multiple independent existing records -> AMBIGUOUS, not silently merged;
      // two legitimate identical amount+date transactions remain distinct + require explicit confirmation.
      else if (distinctExisting > 1 || (hasProbable && distinctExisting > 1))
        classification = "ambiguous-match";
      else if (hasProbable) classification = "probable-financial-duplicate";
      else if (distinctExisting === 1 && !hasAmountDateOnly) classification = "already-recorded";
      // amount+date match alone is AMBIGUOUS not a silent merge.
      else if (hasAmountDateOnly) classification = "ambiguous-match";
      else if (matches.length === 1 && matches[0]!.transactionId)
        classification = "already-recorded";
      else classification = "new-transaction";

      return {
        classification,
        matches,
        specialized,
        requiresExplicitConfirmation: true,
        autoMerge: false,
      };
    });
  }

  return { reconcile, requiresSpecializedWorkflow };
}
