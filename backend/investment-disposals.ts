import type { PoolClient } from "pg";
import type {
  Account,
  Investment,
  InvestmentDisposal,
  Transaction,
} from "../src/domain/models/entities";
import { payloadSchema } from "../src/data/backup/v2";
import type { Change } from "../src/data/cloud/sync";
import { workspaceTables } from "../src/data/cloud/workspace-tables";
import {
  compatibleDisposalCredit,
  eligibleProceedsAccount,
  investmentDisposalLinksError,
  preservesDisposalCredit,
  preservesDisposalEvidence,
  sameOriginalCredit,
  type DisposalLinkRows,
} from "../src/data/investment-disposals";
import { HttpError } from "./auth";
import { decode } from "./workspace";

type Row = Record<string, unknown>;

function invalid(message: string): never {
  throw new HttpError(422, message);
}

const relatedFilters = {
  investmentOccurrences: "linked_transaction_id=ANY($2::text[])",
  recurringOccurrences: "linked_transaction_id=ANY($2::text[])",
  emiInstallments: "linked_transaction_id=ANY($2::text[])",
  loanInstallments: "linked_transaction_id=ANY($2::text[])",
  cardPayments:
    "card_transaction_id=ANY($2::text[]) OR source_transaction_id=ANY($2::text[]) OR fee_transaction_id=ANY($2::text[])",
  lendingEntries: "linked_transaction_id=ANY($2::text[]) OR source_transaction_id=ANY($2::text[])",
  splitAllocations: "transaction_id=ANY($2::text[])",
} satisfies Partial<Record<keyof DisposalLinkRows, string>>;

const relatedStores = Object.keys(relatedFilters) as (keyof typeof relatedFilters)[];

async function readRows(
  client: PoolClient,
  owner: string,
  store: keyof DisposalLinkRows,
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

async function readCredits(client: PoolClient, owner: string, filter: string, ids: string[]) {
  const { rows } = await client.query<{ data: Row }>(
    `SELECT to_jsonb(t) || jsonb_build_object('additional_payment_methods', (
      SELECT jsonb_agg(to_jsonb(m)) FROM panam.transaction_payment_methods m
      WHERE m.owner_id=t.owner_id AND m.transaction_id=t.id
    )) AS data FROM panam.transactions t WHERE t.owner_id=$1 AND (${filter})`,
    [owner, ids],
  );
  return rows.map(
    ({ data }) => decode(data, ["has_additional_payment_methods"]) as unknown as Transaction,
  );
}

/** Validate immutable preimages and the account delta before any proceeds write. */
export async function assertDisposalCommand(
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
  const startsDisposal = changes.some(
    ({ store, row }) =>
      (store === "investments" && row?.disposals !== undefined) ||
      (store === "transactions" && row?.investmentDisposal !== undefined),
  );
  if (!startsDisposal) {
    const { rowCount } = await client.query(
      "SELECT 1 FROM panam.investments WHERE owner_id=$1 AND disposals IS NOT NULL LIMIT 1",
      [owner],
    );
    if (!rowCount) return false;
  }

  const additions: InvestmentDisposal[] = [];
  for (const { id, row } of changes.filter(({ store }) => store === "investments")) {
    const [stored] = await readRows(client, owner, "investments", "id=ANY($2::text[])", [id]);
    const before = stored as unknown as Investment | undefined;
    const after = row as unknown as Investment | null;
    if (before && !preservesDisposalEvidence(before, after))
      invalid("This command would alter confirmed disposal or acquisition evidence.");
    if (after?.disposals) {
      if (!payloadSchema.shape.investments.element.safeParse(row).success)
        invalid("Confirmed disposal allocations do not match FIFO evidence.");
      additions.push(...after.disposals.slice(before?.disposals?.length ?? 0));
    }
  }

  const transactionChanges = changes.filter(({ store }) => store === "transactions");
  const beforeCredits = new Map(
    (transactionChanges.length
      ? await readCredits(
          client,
          owner,
          "t.id=ANY($2::text[])",
          transactionChanges.map(({ id }) => id),
        )
      : []
    ).map((tx) => [tx.id, tx]),
  );
  const newProceeds = new Set<string>();
  const accountDeltas = new Map<string, bigint>();
  const requiredAccountChanges = new Set<string>();
  for (const disposal of additions) {
    const { proceeds } = disposal;
    if (proceeds.kind === "historical") continue;
    const { transactionId, accountId } = proceeds;
    if (newProceeds.has(transactionId))
      invalid("A proceeds credit can belong to only one disposal.");
    newProceeds.add(transactionId);
    const change = transactionChanges.find((entry) => entry.id === transactionId);
    const after = change?.row as unknown as Transaction | null | undefined;
    const before = beforeCredits.get(transactionId);
    if (
      !after ||
      !compatibleDisposalCredit(after, accountId, disposal.netProceedsMinor, disposal.disposedOn)
    )
      invalid("The command must include an exact matching proceeds credit.");
    if (proceeds.kind === "funded") {
      if (before) invalid("A new proceeds credit cannot replace an existing transaction.");
      accountDeltas.set(
        accountId,
        (accountDeltas.get(accountId) ?? 0n) + BigInt(disposal.netProceedsMinor),
      );
      requiredAccountChanges.add(accountId);
    } else {
      if (!before || before.investmentDisposal || !sameOriginalCredit(before, after))
        invalid("Choose an existing credit and preserve its original payment evidence.");
      if (!accountDeltas.has(accountId)) accountDeltas.set(accountId, 0n);
    }
  }

  const otherCredits: Transaction[] = [];
  for (const { id, row } of transactionChanges) {
    const before = beforeCredits.get(id);
    const after = row as unknown as Transaction | null;
    if (before?.investmentDisposal) {
      if (!after || !preservesDisposalCredit(before, after))
        invalid("This command would alter a confirmed proceeds credit.");
      const accountId = before.accountId!;
      if (!accountDeltas.has(accountId)) accountDeltas.set(accountId, 0n);
    } else if (!newProceeds.has(id)) {
      if (after?.investmentDisposal) invalid("A proceeds credit requires a matching new disposal.");
      if (before) otherCredits.push(before);
      if (after) otherCredits.push(after);
    }
  }
  if (
    otherCredits.some(
      ({ accountId, toAccountId, paidByPersonId }) =>
        !paidByPersonId &&
        ((accountId && accountDeltas.has(accountId)) ||
          (toAccountId && accountDeltas.has(toAccountId))),
    )
  )
    invalid("Record other changes to a proceeds account separately.");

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
          await readCredits(
            client,
            owner,
            "t.investment_disposal IS NOT NULL AND t.account_id=ANY($2::text[])",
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
      invalid("This account is linked to a confirmed proceeds credit.");
  }
  for (const [id, delta] of accountDeltas) {
    const before = beforeAccounts.get(id);
    const change = accountChanges.find((entry) => entry.id === id);
    const after = change ? (change.row as unknown as Account | null) : before;
    if (
      !eligibleProceedsAccount(before) ||
      !eligibleProceedsAccount(after) ||
      before.type !== after.type ||
      (requiredAccountChanges.has(id) && !change)
    )
      invalid("The proceeds credit requires an available account and its updated balance.");
    if (
      !Number.isSafeInteger(after.balanceMinor) ||
      BigInt(after.balanceMinor) !== BigInt(before.balanceMinor) + delta
    )
      invalid("The account balance does not match the proceeds credit.");
  }
  return true;
}

/** Validate the final owner-scoped relationships before advancing the checkpoint. */
export async function assertDisposalRelationships(
  client: PoolClient,
  owner: string,
): Promise<void> {
  const investments = (await readRows(client, owner, "investments")) as unknown as Investment[];
  const creditIds = investments.flatMap(({ disposals }) =>
    (disposals ?? []).flatMap(({ proceeds }) =>
      proceeds.kind === "historical" ? [] : [proceeds.transactionId],
    ),
  );
  const accounts = await readRows(client, owner, "accounts");
  const transactions = await readCredits(
    client,
    owner,
    "t.investment_disposal IS NOT NULL OR t.id=ANY($2::text[]) OR t.refunded_transaction_id=ANY($2::text[])",
    creditIds,
  );
  const related: Record<string, Row[]> = {};
  for (const key of relatedStores)
    related[key] = creditIds.length
      ? await readRows(client, owner, key, relatedFilters[key], creditIds)
      : [];
  const error = investmentDisposalLinksError({
    ...related,
    accounts,
    investments,
    transactions,
  } as unknown as DisposalLinkRows);
  if (error) invalid(error);
}
