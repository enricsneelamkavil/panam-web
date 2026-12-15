import type { PoolClient } from "pg";
import type {
  Account,
  Investment,
  InvestmentDistribution,
  Transaction,
} from "../src/domain/models/entities";
import { sortedStringify } from "../src/data/backup/json";
import { payloadSchema } from "../src/data/backup/v2";
import type { Change } from "../src/data/cloud/sync";
import { workspaceTables } from "../src/data/cloud/workspace-tables";
import {
  attachExistingDistributionPayment,
  compatibleDistributionCredit,
  compatibleDistributionDebit,
  distributionLinksError,
  eligibleDistributionAccount,
  matchesReinvestmentLot,
  preservesDistributionCredit,
  preservesDistributionEvidence,
  type DistributionLinkRows,
} from "../src/data/investment-distributions";
import { HttpError } from "./auth";
import { decode } from "./workspace";

type Row = Record<string, unknown>;

function invalid(message: string): never {
  throw new HttpError(422, message);
}

const relatedStores = [
  "investmentOccurrences",
  "recurringOccurrences",
  "emiInstallments",
  "loanInstallments",
  "cardPayments",
  "lendingEntries",
  "splitAllocations",
] as const;

async function readRows(
  client: PoolClient,
  owner: string,
  store: keyof DistributionLinkRows,
  filter = "TRUE",
  ids?: string[],
): Promise<Row[]> {
  const { rows } = await client.query<{ data: Row }>(
    `SELECT to_jsonb(t) AS data FROM panam.${workspaceTables[store]} t
     WHERE owner_id=$1 AND (${filter})`,
    ids === undefined ? [owner] : [owner, ids],
  );
  return rows.map(({ data }) => decode(data, ["has_additional_payment_methods"]));
}

async function readDistributionTransactions(
  client: PoolClient,
  owner: string,
  filter: string,
  ids: string[],
): Promise<Transaction[]> {
  const { rows } = await client.query<{ data: Row }>(
    `SELECT to_jsonb(t) || jsonb_build_object('additional_payment_methods', (
       SELECT jsonb_agg(to_jsonb(m)) FROM panam.transaction_payment_methods m
       WHERE m.owner_id=t.owner_id AND m.transaction_id=t.id
     )) AS data FROM panam.transactions t WHERE t.owner_id=$1 AND (${filter})`,
    [owner, ids],
  );
  return rows.map(({ data }) => decode(data, ["has_additional_payment_methods"]) as unknown as Transaction);
}

/** Validate immutable preimages and the account delta before any distribution write. */
export async function assertDistributionCommand(
  client: PoolClient,
  owner: string,
  changes: Change[],
): Promise<boolean> {
  const relevant = changes.some(
    ({ store }) =>
      store === "accounts" ||
      store === "transactions" ||
      store === "investments" ||
      relatedStores.some((key) => key === store),
  );
  if (!relevant) return false;
  const startsDistribution = changes.some(
    ({ store, row }) =>
      (store === "investments" && (row?.distributions !== undefined ||
        (row?.acquisition as Investment["acquisition"] | undefined)?.lots.some(({ reinvestmentFrom }) => reinvestmentFrom))) ||
      (store === "transactions" && row?.investmentDistribution !== undefined),
  );
  if (!startsDistribution) {
    const { rowCount } = await client.query(
      "SELECT 1 FROM panam.investments WHERE owner_id=$1 AND distributions IS NOT NULL LIMIT 1",
      [owner],
    );
    if (!rowCount) return false;
  }

  const additions: InvestmentDistribution[] = [];
  for (const { id, row } of changes.filter(({ store }) => store === "investments")) {
    const [stored] = await readRows(client, owner, "investments", "id=ANY($2::text[])", [id]);
    const before = stored as unknown as Investment | undefined;
    const after = row as unknown as Investment | null;
    if (before && !preservesDistributionEvidence(before, after))
      invalid("This command would alter confirmed distribution evidence.");
    const previousLots = before?.acquisition?.lots ?? [];
    const nextLots = after?.acquisition?.lots ?? [];
    for (const lot of previousLots) {
      if (lot.reinvestmentFrom && !nextLots.some((next) => sortedStringify(next) === sortedStringify(lot)))
        invalid("This command would alter an originating reinvestment lot.");
    }
    for (const lot of nextLots) {
      if (!lot.reinvestmentFrom || previousLots.some((prior) => prior.id === lot.id && prior.reinvestmentFrom === lot.reinvestmentFrom)) continue;
      const distribution = after?.distributions?.find(({ id }) => id === lot.reinvestmentFrom);
      if (!distribution || !matchesReinvestmentLot(distribution, lot))
        invalid("A reinvestment lot requires matching originating distribution evidence.");
    }
    if (after?.distributions) {
      if (!payloadSchema.shape.investments.element.safeParse(row).success)
        invalid("Confirmed distributions do not match validation evidence.");
      const beforeLength = before?.distributions?.length ?? 0;
      const lots = after.acquisition?.lots ?? [];
      for (const distribution of after.distributions.slice(beforeLength)) {
        if (!distribution.reinvestment) continue;
        const linked = lots.filter(({ reinvestmentFrom }) => reinvestmentFrom === distribution.id);
        if (linked.length !== 1 || !matchesReinvestmentLot(distribution, linked[0]!))
          invalid("A direct reinvestment requires one acquisition lot with matching units, price, date and net basis.");
      }
      additions.push(...after.distributions.slice(beforeLength));
    }
  }

  const transactionChanges = changes.filter(({ store }) => store === "transactions");
  const beforeTx = new Map(
    (transactionChanges.length
      ? await readDistributionTransactions(
          client,
          owner,
          "t.id=ANY($2::text[])",
          transactionChanges.map(({ id }) => id),
        )
      : []
    ).map((tx) => [tx.id, tx]),
  );
  const newDistributionTx = new Set<string>();
  const accountDeltas = new Map<string, bigint>();
  const requiredAccountChanges = new Set<string>();
  for (const distribution of additions) {
    const { proceeds } = distribution;
    if (proceeds.kind === "historical") continue;
    const { transactionId, accountId } = proceeds;
    if (newDistributionTx.has(transactionId!))
      invalid("A distribution transaction can belong to only one distribution.");
    newDistributionTx.add(transactionId!);
    const change = transactionChanges.find((entry) => entry.id === transactionId);
    const after = change?.row as unknown as Transaction | null | undefined;
    const before = beforeTx.get(transactionId!);
    if (!after || !accountId ||
        after.investmentDistribution?.investmentId !== distribution.investmentId ||
        after.investmentDistribution.distributionId !== distribution.id)
      invalid("The command must include the exact matching distribution provenance.");
    if (proceeds.kind === "funded") {
      const compatible = distribution.kind === "cashDividend"
        ? compatibleDistributionCredit
        : compatibleDistributionDebit;
      const unlinked = { ...after };
      delete unlinked.investmentDistribution;
      if (before || !compatible(unlinked, accountId, distribution.netAmountMinor, distribution.occurredOn))
        invalid("A new distribution requires an exact new transaction.");
      const delta = BigInt(distribution.netAmountMinor) * (distribution.kind === "cashDividend" ? 1n : -1n);
      accountDeltas.set(accountId, (accountDeltas.get(accountId) ?? 0n) + delta);
      requiredAccountChanges.add(accountId);
    } else {
      const linked = before && attachExistingDistributionPayment(before, distribution);
      if (!linked || !linked.ok ||
          sortedStringify({ ...linked.value, updatedAt: undefined, additionalPaymentMethods: undefined }) !==
          sortedStringify({ ...after, updatedAt: undefined, additionalPaymentMethods: undefined }) ||
          after.additionalPaymentMethods?.length)
        invalid("Choose an existing transaction and preserve its original distribution evidence.");
      if (!accountDeltas.has(accountId!)) accountDeltas.set(accountId!, 0n);
    }
  }

  const otherTxs: Transaction[] = [];
  for (const { id, row } of transactionChanges) {
    const before = beforeTx.get(id);
    const after = row as unknown as Transaction | null;
    if (before?.investmentDistribution) {
      if (!after || !preservesDistributionCredit(before, after))
        invalid("This command would alter a confirmed distribution transaction.");
      const accountId = before.accountId!;
      if (!accountDeltas.has(accountId)) accountDeltas.set(accountId, 0n);
    } else if (!newDistributionTx.has(id)) {
      if (after?.investmentDistribution) invalid("A distribution transaction requires a matching new distribution.");
      if (before) otherTxs.push(before);
      if (after) otherTxs.push(after);
    }
  }
  if (
    otherTxs.some(
      ({ accountId, toAccountId, paidByPersonId }) =>
        !paidByPersonId &&
        ((accountId && accountDeltas.has(accountId)) ||
          (toAccountId && accountDeltas.has(toAccountId))),
    )
  )
    invalid("Record other changes to a distribution account separately.");

  const accountChanges = changes.filter(({ store }) => store === "accounts");
  const accountIds = [...new Set([...accountChanges.map(({ id }) => id), ...accountDeltas.keys()])];
  const accounts = accountIds.length
    ? await readRows(client, owner, "accounts", "id=ANY($2::text[])", accountIds)
    : [];
  const beforeAccounts = new Map(
    accounts.map((row) => [row.id as string, row as unknown as Account]),
  );
  const protectedAccountIds = accountChanges.length
    ? new Set(
        (
          await readDistributionTransactions(
            client,
            owner,
            "t.investment_distribution IS NOT NULL AND t.account_id=ANY($2::text[])",
            accountChanges.map(({ id }) => id),
          )
        ).map(({ accountId }) => accountId),
      )
    : new Set<string>();
  for (const { id, row } of accountChanges) {
    if (
      protectedAccountIds.has(id) &&
      (!row || row.deletedAt !== undefined || row.type !== beforeAccounts.get(id)?.type)
    )
      invalid("This account is linked to a confirmed distribution transaction.");
  }
  for (const [id, delta] of accountDeltas) {
    const before = beforeAccounts.get(id);
    const change = accountChanges.find((entry) => entry.id === id);
    const after = change ? (change.row as unknown as Account | null) : before;
    if (
      !before || !after ||
      !eligibleDistributionAccount(before) ||
      !eligibleDistributionAccount(after) ||
      before.type !== after.type ||
      (requiredAccountChanges.has(id) && !change)
    )
      invalid("The distribution transaction requires an available account and its updated balance.");
    if (
      !Number.isSafeInteger(after.balanceMinor) ||
      BigInt(after.balanceMinor) !== BigInt(before.balanceMinor) + delta
    )
      invalid("The account balance does not match the distribution transaction.");
  }
  return true;
}

/** Validate the final owner-scoped distribution relationships before advancing the checkpoint. */
export async function assertDistributionRelationships(
  client: PoolClient,
  owner: string,
): Promise<void> {
  const investments = (await readRows(client, owner, "investments")) as unknown as Investment[];
  const distTxIds = investments.flatMap(({ distributions }) =>
    (distributions ?? []).flatMap(({ proceeds }) =>
      proceeds.kind === "historical" ? [] : [proceeds.transactionId!],
    ),
  );
  const accountRows = await readRows(client, owner, "accounts");
  const accounts = accountRows.map((row) => ({ id: row.id as string, type: row.type as string }));
  const transactions = await readDistributionTransactions(
    client,
    owner,
    "t.investment_distribution IS NOT NULL OR t.id=ANY($2::text[]) OR t.refunded_transaction_id=ANY($2::text[])",
    distTxIds,
  );
  const error = distributionLinksError({
    accounts,
    investments,
    transactions,
  });
  if (error) invalid(error);
}
