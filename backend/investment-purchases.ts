import type { PoolClient } from "pg";
import type { Account, Investment, Transaction } from "../src/domain/models/entities";
import { balanceDelta } from "../src/domain/services/balance";
import type { Change } from "../src/data/cloud/sync";
import { workspaceTables } from "../src/data/cloud/workspace-tables";
import {
  investmentPurchaseLinksError,
  lotPaymentId,
  preservesPurchaseEvidence,
  samePurchaseDebit,
  type PurchaseLinkRows,
} from "../src/data/investment-purchase-links";
import { HttpError } from "./auth";
import { decode } from "./workspace";

type Row = Record<string, unknown>;

const purchaseLinks = `'$.lots[*].purchase ? (@.kind == "funded" || @.kind == "linked")'`;

function invalid(message: string): never {
  throw new HttpError(422, message);
}

/** Preserve posted evidence when a general workspace postimage edits a holding. */
export function assertPurchaseLotsPreserved(before: Row, after: Change["row"]): void {
  const prior = decode(before) as unknown as Investment;
  const next = after as unknown as Investment | null;
  if (!preservesPurchaseEvidence(prior, next)) {
    invalid("This change would alter confirmed purchase evidence.");
  }
}

const relatedRows = {
  investments: "t.id=ANY($3::text[]) OR t.linked_transaction_id=ANY($2::text[])",
  investmentOccurrences: "t.parent_id=ANY($3::text[]) OR t.linked_transaction_id=ANY($2::text[])",
  transactions: "t.id=ANY($2::text[]) OR t.investment_purchase IS NOT NULL",
  recurringOccurrences: "t.linked_transaction_id=ANY($2::text[])",
  emiInstallments: "t.linked_transaction_id=ANY($2::text[])",
  loanInstallments: "t.linked_transaction_id=ANY($2::text[])",
  cardPayments:
    "t.card_transaction_id=ANY($2::text[]) OR t.source_transaction_id=ANY($2::text[]) OR t.fee_transaction_id=ANY($2::text[])",
  lendingEntries:
    "t.linked_transaction_id=ANY($2::text[]) OR t.source_transaction_id=ANY($2::text[])",
  splitAllocations: "t.transaction_id=ANY($2::text[])",
} satisfies Record<keyof PurchaseLinkRows, string>;

const relationshipStores = Object.keys(relatedRows) as (keyof PurchaseLinkRows)[];

async function scopedRows(
  client: PoolClient,
  owner: string,
  key: keyof PurchaseLinkRows,
  paymentIds: string[],
  holdingIds: string[],
) {
  const table = workspaceTables[key];
  const filter = relatedRows[key];
  const data =
    key === "transactions"
      ? `to_jsonb(t) || jsonb_build_object('additional_payment_methods', (
      SELECT jsonb_agg(to_jsonb(m)) FROM panam.transaction_payment_methods m
      WHERE m.owner_id=t.owner_id AND m.transaction_id=t.id
    ))`
      : "to_jsonb(t)";
  const params = filter.includes("$3") ? [owner, paymentIds, holdingIds] : [owner, paymentIds];
  const result = await client.query<{ row: Row }>(
    `SELECT ${data} AS row FROM panam.${table} t WHERE t.owner_id=$1 AND (${filter})`,
    params,
  );
  return result.rows.map(({ row }) => decode(row, ["has_additional_payment_methods"]));
}

async function hasPurchaseLinks(client: PoolClient, owner: string) {
  return (
    (
      await client.query(
        `SELECT 1 FROM panam.investments WHERE owner_id=$1
     AND jsonb_path_exists(acquisition, ${purchaseLinks}) LIMIT 1`,
        [owner],
      )
    ).rowCount !== 0
  );
}

/** Check payment postimages and exact account effects before writing a workspace command. */
export async function assertPurchaseCommand(
  client: PoolClient,
  owner: string,
  changes: Change[],
): Promise<boolean> {
  const transactions = changes.filter(({ store }) => store === "transactions");
  const touchesLinks = changes.some(({ store }) => relationshipStores.some((key) => key === store));
  if (!touchesLinks) return false;
  const claimsExisting = await hasPurchaseLinks(client, owner);
  const startsPurchase =
    transactions.some(({ row }) => row?.investmentPurchase !== undefined) ||
    changes.some(
      ({ store, row }) =>
        store === "investments" &&
        (row?.acquisition as Investment["acquisition"] | undefined)?.lots.some(lotPaymentId),
    );
  if (!claimsExisting && !startsPurchase) return false;

  const debits = new Map<string, bigint>();
  for (const { id, row } of transactions) {
    const result = await client.query<{ row: Row; claimed: boolean }>(
      `SELECT to_jsonb(t) AS row, EXISTS (
         SELECT 1 FROM panam.investments i,
           LATERAL jsonb_path_query(i.acquisition, ${purchaseLinks}) payment
         WHERE i.owner_id=t.owner_id AND payment->>'transactionId'=t.id
       ) AS claimed FROM panam.transactions t WHERE t.owner_id=$1 AND t.id=$2`,
      [owner, id],
    );
    const stored = result.rows[0];
    const next = row as unknown as Transaction | null;
    if (stored?.claimed || stored?.row.investment_purchase) {
      const before = decode(stored.row) as unknown as Transaction;
      if (!next || !samePurchaseDebit(before, next)) {
        invalid("This command would change a confirmed purchase payment.");
      }
    } else if (next?.investmentPurchase) {
      if (stored || !next.accountId)
        invalid("A funded purchase requires a new debit and funding account.");
      debits.set(next.accountId, (debits.get(next.accountId) ?? 0n) + BigInt(next.amountMinor));
    }
  }

  for (const [id, amount] of debits) {
    const result = await client.query<{ row: Row }>(
      "SELECT to_jsonb(a) AS row FROM panam.accounts a WHERE owner_id=$1 AND id=$2",
      [owner, id],
    );
    const before = result.rows[0]?.row;
    const after = changes.find((change) => change.store === "accounts" && change.id === id)?.row;
    if (
      !before ||
      before.deleted_at_ms != null ||
      !after ||
      after.deletedAt !== undefined ||
      after.type !== before.type ||
      amount > BigInt(Number.MAX_SAFE_INTEGER) ||
      amount <= 0n
    ) {
      invalid("A funded purchase requires an available funding account and its updated balance.");
    }
    const delta = balanceDelta(before.type as Account["type"], Number(amount), "expense");
    if (
      typeof after.balanceMinor !== "number" ||
      BigInt(after.balanceMinor) !== BigInt(before.balance_minor as number) + BigInt(delta)
    ) {
      invalid("The funding balance does not match the purchase debit.");
    }
  }
  return true;
}

/** Check the final owner ledger before advancing the checkpoint or recording a receipt. */
export async function assertPurchaseRelationships(
  client: PoolClient,
  owner: string,
): Promise<void> {
  const { rows: purchases } = await client.query<{ id: string; payment_id: string }>(
    `SELECT i.id, payment->>'transactionId' AS payment_id FROM panam.investments i,
      LATERAL jsonb_path_query(i.acquisition, ${purchaseLinks}) payment
     WHERE i.owner_id=$1`,
    [owner],
  );
  const paymentIds = [...new Set(purchases.map(({ payment_id }) => payment_id))];
  const holdingIds = [...new Set(purchases.map(({ id }) => id))];
  const rows = await Promise.all(
    relationshipStores.map(async (key) => [
      key,
      await scopedRows(client, owner, key, paymentIds, holdingIds),
    ]),
  );
  const error = investmentPurchaseLinksError(
    Object.fromEntries(rows) as unknown as PurchaseLinkRows,
  );
  if (error) invalid(error);
}
