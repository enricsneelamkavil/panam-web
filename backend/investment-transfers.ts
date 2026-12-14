import type { PoolClient } from "pg";
import { sortedStringify } from "../src/data/backup/json";
import { payloadSchema } from "../src/data/backup/v2";
import type { Change } from "../src/data/cloud/sync";
import {
  investmentTransferLinksError,
  preservesTransferEvidence,
} from "../src/data/investment-transfers";
import type { Account, Investment, InvestmentTransfer } from "../src/domain/models/entities";
import { toLocalDate } from "../src/domain/dates";
import { previewInvestmentTransfer } from "../src/domain/services/investment-disposals";
import { HttpError } from "./auth";
import { decode } from "./workspace";

function invalid(message: string): never {
  throw new HttpError(422, message);
}

function transferPostimageMatches(expected: Investment, actual: Investment | undefined) {
  return (
    actual !== undefined &&
    sortedStringify({ ...expected, updatedAt: undefined }) ===
      sortedStringify({ ...actual, updatedAt: undefined })
  );
}

/** Check both postimages against owner-scoped preimages under the workspace lock. */
export async function assertTransferCommand(client: PoolClient, owner: string, changes: Change[]) {
  const investmentChanges = changes.filter(({ store }) => store === "investments");
  const accountChanges = changes.filter(({ store }) => store === "accounts");
  if (!investmentChanges.length && !accountChanges.length) return;

  const { rows } = await client.query<{ data: Record<string, unknown> }>(
    `SELECT to_jsonb(i) AS data FROM panam.investments i
     WHERE owner_id=$1 AND (transfers IS NOT NULL OR id=ANY($2::text[]))`,
    [owner, investmentChanges.map(({ id }) => id)],
  );
  const before = new Map(
    rows.map(({ data }) => {
      const investment = decode(data) as unknown as Investment;
      return [investment.id, investment] as const;
    }),
  );
  const after = new Map(before);
  const additions: InvestmentTransfer[] = [];
  for (const { id, row } of investmentChanges) {
    const previous = before.get(id);
    const next = row as unknown as Investment | null;
    if (previous && !preservesTransferEvidence(previous, next))
      invalid("This command would alter confirmed investment transfer evidence.");
    if (next?.transfers) {
      if (!payloadSchema.shape.investments.element.safeParse(row).success)
        invalid("The investment transfer history or its FIFO allocations are invalid.");
      additions.push(...next.transfers.slice(previous?.transfers?.length ?? 0));
    }
    if (next) after.set(id, next);
    else after.delete(id);
  }

  if (additions.length) {
    const transfer = additions[0]!;
    const source = before.get(transfer.sourceId);
    const destination = before.get(transfer.destinationId);
    if (
      changes.length !== 2 ||
      additions.length !== 2 ||
      !source ||
      !destination ||
      transfer.transferredOn > toLocalDate(Date.now())
    )
      invalid("Submit one transfer with both existing holding postimages in the same command.");
    if (transfer.destinationStartsEmpty) {
      const contributed = await client.query(
        "SELECT 1 FROM panam.investment_occurrences WHERE owner_id=$1 AND parent_id=$2 AND is_contributed LIMIT 1",
        [owner, destination.id],
      );
      if (contributed.rowCount) invalid("The destination has recorded contributions.");
    }
    const expected = previewInvestmentTransfer(source, destination, transfer);
    if (!expected.ok) invalid(expected.error.message);
    if (
      !transferPostimageMatches(expected.value.sourceAfter, after.get(source.id)) ||
      !transferPostimageMatches(expected.value.destinationAfter, after.get(destination.id))
    )
      invalid("The transfer postimages do not match the confirmed holdings and FIFO allocations.");
  }

  const linkedAccounts = [
    ...new Set(
      [...after.values()].flatMap(({ transfers, accountId }) =>
        transfers?.length && accountId !== undefined ? [accountId] : [],
      ),
    ),
  ];
  if (![...after.values()].some(({ transfers }) => transfers?.length)) return;
  const accounts = new Map<string, Pick<Account, "id" | "deletedAt">>();
  if (linkedAccounts.length) {
    const { rows } = await client.query<{ id: string; deleted_at_ms: string | null }>(
      "SELECT id, deleted_at_ms FROM panam.accounts WHERE owner_id=$1 AND id=ANY($2::text[])",
      [owner, linkedAccounts],
    );
    for (const row of rows) {
      if (row.deleted_at_ms === null) accounts.set(row.id, { id: row.id });
    }
    for (const { id, row } of accountChanges) {
      if (!linkedAccounts.includes(id)) continue;
      if (row && row.deletedAt === undefined) accounts.set(id, { id });
      else accounts.delete(id);
    }
  }
  const error = investmentTransferLinksError([...after.values()], [...accounts.values()]);
  if (error) invalid(error);
}
