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
import type { Pool, PoolClient } from "pg";
import { diffDays } from "../src/domain/dates";
import { DATE_TOLERANCE_DAYS } from "../src/domain/import/statementReconciler";
import { HttpError } from "./auth";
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

type Posting = {
  accountId: string;
  amountMinor: number;
  direction: "credit" | "debit";
  localDate: string;
};

const postingTypes = {
  credit: ["income", "refund", "interest", "dividend"],
  debit: ["expense", "taxAndFee"],
};

type LedgerPosting = {
  account_id: string | null;
  amount_minor: string;
  local_date: string;
  type: string;
  is_special: boolean;
};

export function ledgerMatchLinkable(posting: Posting, row: LedgerPosting) {
  if (
    row.is_special ||
    row.account_id !== posting.accountId ||
    Number(row.amount_minor) !== posting.amountMinor ||
    Math.abs(diffDays(row.local_date, posting.localDate)) > DATE_TOLERANCE_DAYS
  )
    return false;
  return postingTypes[posting.direction].includes(row.type);
}

export async function findLedgerMatches(
  client: PoolClient,
  candidate: Posting,
  referenceTransactions: readonly string[] = [],
  sourceTransactions: readonly string[] = [],
) {
  const { rows } = await client.query<
    LedgerPosting & {
      id: string;
      local_date: string;
      name: string;
      to_account_id: string | null;
      imported: boolean;
      revision: string;
      count: number;
      latest: string;
    }
  >(
    `SELECT t.id, t.amount_minor::text, t.local_date::text,
        coalesce(nullif(t.merchant_name,''),nullif(t.note,''),t.type::text) AS name,
        t.account_id,t.to_account_id,t.type::text,t.revision,count(*) OVER()::integer AS count,max(t.revision) OVER() AS latest,
        (EXISTS (SELECT 1 FROM panam.transaction_email_reviews r WHERE r.owner_id=t.owner_id AND r.transaction_id=t.id)
         OR EXISTS (SELECT 1 FROM panam.statement_review_lines r WHERE r.owner_id=t.owner_id AND r.transaction_id=t.id)) AS imported,
        (t.is_lending_repayment OR t.is_card_payment_settlement) AS is_special
     FROM panam.transactions t
     WHERE t.deleted_at_ms IS NULL AND t.amount_minor>0 AND (
       t.id=ANY($6::text[]) OR (
         t.local_date BETWEEN $1::date-${DATE_TOLERANCE_DAYS} AND $1::date+${DATE_TOLERANCE_DAYS}
         AND (t.account_id=$2 OR t.to_account_id=$2) AND t.amount_minor=$3
         AND (t.type=ANY($4::panam.transaction_type[]) OR t.type IN ('selfTransfer','cashWithdrawal'))
       ))
     ORDER BY (t.id=ANY($5::text[])) DESC,
       (cardinality($6::text[])=0 OR (t.account_id=$2 AND t.amount_minor=$3
         AND t.local_date BETWEEN $1::date-${DATE_TOLERANCE_DAYS} AND $1::date+${DATE_TOLERANCE_DAYS})) DESC NULLS LAST,
       (t.id=ANY($6::text[])) DESC,t.local_date,t.id LIMIT 10`,
    [
      candidate.localDate,
      candidate.accountId,
      candidate.amountMinor,
      postingTypes[candidate.direction],
      referenceTransactions,
      sourceTransactions,
    ],
  );
  return rows;
}

/** Check authoritative references before limiting the number of review suggestions. */
export async function networkReferenceMatches(
  client: PoolClient,
  posting: Posting | undefined,
  referenceHash: string | undefined,
) {
  const matching = new Set<string>();
  const conflicting = new Set<string>();
  if (!posting || !referenceHash) return { matching, conflicting };
  const { rows } = await client.query<{ id: string; matches: boolean; conflicts: boolean }>(
    `SELECT t.id, bool_or(e.reference_hash=$5) AS matches, bool_or(e.reference_hash<>$5) AS conflicts
     FROM panam.transactions t
     JOIN LATERAL (
       SELECT encode(sha256(convert_to(r.extraction->>'reference','UTF8')),'hex') AS reference_hash
       FROM panam.transaction_email_reviews r
       WHERE r.owner_id=t.owner_id AND r.transaction_id=t.id AND r.decision='imported'
         AND r.extraction->>'referenceKind'='network' AND r.extraction->>'reference' IS NOT NULL
       UNION ALL
       SELECT r.network_reference_hash AS reference_hash
       FROM panam.statement_review_lines r
       WHERE r.owner_id=t.owner_id AND r.transaction_id=t.id AND r.decision='imported'
         AND r.network_reference_hash IS NOT NULL
     ) e ON true
     WHERE t.deleted_at_ms IS NULL AND t.account_id=$2 AND t.amount_minor=$3
       AND t.local_date BETWEEN $1::date-${DATE_TOLERANCE_DAYS} AND $1::date+${DATE_TOLERANCE_DAYS}
       AND t.type=ANY($4::panam.transaction_type[])
       AND NOT (t.is_lending_repayment OR t.is_card_payment_settlement)
     GROUP BY t.id`,
    [
      posting.localDate,
      posting.accountId,
      posting.amountMinor,
      postingTypes[posting.direction],
      referenceHash,
    ],
  );
  for (const row of rows) {
    if (row.matches) matching.add(row.id);
    if (row.conflicts) conflicting.add(row.id);
  }
  return { matching, conflicting };
}

export function resolveDuplicateDecision(
  token: string | null,
  matches: readonly { id: string; linkable?: boolean | undefined }[],
  decision?: { duplicateToken?: string | undefined; linkTransactionId?: string | undefined },
  referenceTransactions: readonly string[] = [],
) {
  if (
    (token || decision?.duplicateToken !== undefined) &&
    (!token || token !== decision?.duplicateToken)
  )
    throw new HttpError(
      409,
      decision?.duplicateToken
        ? "Review the current ledger matches before approving."
        : "A possible matching ledger transaction exists. Review it before importing.",
    );
  const target = decision?.linkTransactionId;
  if (target !== undefined) {
    if (
      !token ||
      !matches.some((match) => match.id === target && match.linkable) ||
      (referenceTransactions.length > 0 && !referenceTransactions.includes(target))
    )
      throw new HttpError(409, "The selected transaction is no longer eligible for this source.");
    return target;
  }
  if (referenceTransactions.length > 0)
    throw new HttpError(409, "This source reference already belongs to a ledger transaction.");
  return null;
}

export function checkApprovalRetry(
  transactionId: string,
  linkedExisting: boolean,
  requestedLink?: string,
) {
  if (requestedLink !== (linkedExisting ? transactionId : undefined))
    throw new HttpError(409, "This source already has a different approval decision.");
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
      if (fp && candidate.sourceId) {
        const exactStatement = await client.query<{
          transaction_id: string | null;
          statement_id: string;
          source_deleted_at: Date | null;
        }>(
          `SELECT l.transaction_id, l.statement_id, s.source_deleted_at FROM panam.statement_review_lines l
           JOIN panam.statement_imports s ON s.owner_id=l.owner_id AND s.id=l.statement_id WHERE l.id::text=$1 AND l.fingerprint=$2`,
          [candidate.sourceId, fp],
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
          ? await findLedgerMatches(client, { ...candidate, accountId: candidate.accountId })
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
      else if (distinctExisting > 1) classification = "ambiguous-match";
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
