/**
 * Integrity checks — `09` §6.5, `10` Phase 2.
 *
 * Four scans, all read-only:
 *
 * 1. **Orphan scan** — every flat FK field whose target row is missing.
 * 2. **Duplicate IDs** — payload-level duplicates (an IndexedDB primary key
 *    cannot duplicate inside a table, so duplicates can only arrive through
 *    an import batch) plus a row/key mismatch scan.
 * 3. **Amount problems** — negative or non-finite money values (`09` §6.5).
 * 4. **Events drift** — derived `events` vs a fresh projection of the
 *    sources, and **balance recalculation diff**: stored `balanceMinor` vs
 *    the balance implied by transactions + card payments.
 *
 * Balance diffs are a *preview*, not a failure (`09` §16.3): iOS lets the
 * user type a balance directly in `AddEditAccountView`, so an account edited
 * that way legitimately differs from a from-zero recomputation by exactly
 * that manual amount. Every other diff means a write skipped its balance
 * effect. The report therefore lists diffs; `ok` covers the other scans.
 */

import type { AccountType, TransactionType } from "@/domain/models/entities";
import { isTransferLike } from "@/domain/models/enums";
import { balanceDelta, cardPaymentCardDelta } from "@/domain/services/balance";

import type { RepoContext } from "./run";
import { collectEventDrafts } from "./events";
import type { PanamDatabase, StoreName } from "../db/schema";

export type OrphanRef = {
  table: StoreName;
  rowId: string;
  field: string;
  targetTable: StoreName;
  targetId: string;
};

/** Every flat FK in the schema (`09` §5.1) and where it must resolve. */
const FK_PLAN: ReadonlyArray<{
  table: StoreName;
  field: string;
  target: StoreName;
}> = [
  { table: "transactions", field: "accountId", target: "accounts" },
  { table: "transactions", field: "toAccountId", target: "accounts" },
  { table: "transactions", field: "categoryId", target: "categories" },
  { table: "transactions", field: "paidByPersonId", target: "people" },
  { table: "transactions", field: "refundedTransactionId", target: "transactions" },
  { table: "lendingEntries", field: "personId", target: "people" },
  { table: "lendingEntries", field: "linkedTransactionId", target: "transactions" },
  { table: "lendingEntries", field: "sourceTransactionId", target: "transactions" },
  { table: "splitAllocations", field: "personId", target: "people" },
  { table: "splitAllocations", field: "transactionId", target: "transactions" },
  { table: "splitAllocations", field: "lendingEntryId", target: "lendingEntries" },
  { table: "recurringPayments", field: "accountId", target: "accounts" },
  { table: "recurringPayments", field: "categoryId", target: "categories" },
  { table: "recurringPayments", field: "personId", target: "people" },
  { table: "recurringOccurrences", field: "parentId", target: "recurringPayments" },
  { table: "recurringOccurrences", field: "linkedTransactionId", target: "transactions" },
  { table: "investments", field: "accountId", target: "accounts" },
  { table: "investments", field: "linkedTransactionId", target: "transactions" },
  { table: "investmentOccurrences", field: "parentId", target: "investments" },
  { table: "investmentOccurrences", field: "linkedTransactionId", target: "transactions" },
  { table: "creditCardEMIs", field: "accountId", target: "accounts" },
  { table: "emiInstallments", field: "parentId", target: "creditCardEMIs" },
  { table: "emiInstallments", field: "linkedTransactionId", target: "transactions" },
  { table: "loans", field: "accountId", target: "accounts" },
  { table: "loanInstallments", field: "parentId", target: "loans" },
  { table: "loanInstallments", field: "linkedTransactionId", target: "transactions" },
  { table: "cardPayments", field: "cardId", target: "accounts" },
  { table: "cardPayments", field: "sourceAccountId", target: "accounts" },
  { table: "cardPayments", field: "extraAmountCategoryId", target: "categories" },
  { table: "cardPayments", field: "cardTransactionId", target: "transactions" },
  { table: "cardPayments", field: "sourceTransactionId", target: "transactions" },
  { table: "cardPayments", field: "feeTransactionId", target: "transactions" },
  { table: "events", field: "accountId", target: "accounts" },
  { table: "events", field: "toAccountId", target: "accounts" },
  { table: "events", field: "categoryId", target: "categories" },
  { table: "events", field: "personId", target: "people" },
];

/** `MoneyEvent.sourceType` → the table its `sourceId` must exist in. */
const EVENT_SOURCE_TABLE: Record<string, StoreName> = {
  transaction: "transactions",
  recurring: "recurringOccurrences",
  investment: "investmentOccurrences",
  emi: "emiInstallments",
  loan: "loanInstallments",
  cardPayment: "cardPayments",
  lending: "lendingEntries",
};

/**
 * Missing FK targets (`09` §6.5 "orphan scan"). **Read-only; no silent repair.**
 *
 * Checkpoint 2D Task 1: every table is read **once** (cached); no table is
 * re-read per foreign key. Detection is byte-for-byte identical (same FK plan,
 * same targets, same ordering); only I/O reduced. `events` reused for its own
 * source check. No schema change.
 */
export async function scanOrphans(db: PanamDatabase): Promise<OrphanRef[]> {
  // one read per table; reused for targets + row scan + events source check
  const tableRows = new Map<StoreName, Array<Record<string, unknown>>>();
  const rowsOf = async (table: StoreName): Promise<Array<Record<string, unknown>>> => {
    const cached = tableRows.get(table);
    if (cached) return cached;
    const rows = (await db.table(table).toArray()) as Array<Record<string, unknown>>;
    tableRows.set(table, rows);
    return rows;
  };

  const targets = new Map<StoreName, Set<string>>();
  for (const plan of FK_PLAN) {
    if (!targets.has(plan.target)) {
      const rows = await rowsOf(plan.target);
      targets.set(
        plan.target,
        new Set(rows.map((row) => String(row.id)).filter((id) => id.length > 0)),
      );
    }
  }

  const orphans: OrphanRef[] = [];
  for (const plan of FK_PLAN) {
    const targetIds = targets.get(plan.target);
    if (!targetIds) continue;
    const rows = await rowsOf(plan.table); // cached; not re-read
    for (const row of rows) {
      const value = row[plan.field];
      if (typeof value !== "string" || value.length === 0) continue;
      if (!targetIds.has(value)) {
        orphans.push({
          table: plan.table,
          rowId: String(row.id),
          field: plan.field,
          targetTable: plan.target,
          targetId: value,
        });
      }
    }
  }

  // Events additionally reference their own source row. (events table read once)
  const events = await rowsOf("events");
  for (const event of events) {
    const sourceType = event["sourceType"];
    const sourceId = event["sourceId"];
    const target = typeof sourceType === "string" ? EVENT_SOURCE_TABLE[sourceType] : undefined;
    if (!target) continue;
    // target tables already cached where in FK_PLAN; otherwise read once
    const targetIds =
      targets.get(target) ?? new Set((await rowsOf(target)).map((row) => String(row.id)));
    if (typeof sourceId !== "string" || !targetIds.has(sourceId)) {
      orphans.push({
        table: "events",
        rowId: String(event.id),
        field: "sourceId",
        targetTable: target,
        targetId: typeof sourceId === "string" ? sourceId : String(sourceId),
      });
    }
  }

  return orphans;
}

export type DuplicateId = {
  table: StoreName | "backup";
  id: string;
  count: number;
};

/**
 * Duplicate keys inside a list of rows. An IndexedDB table cannot hold two
 * rows with one primary key (`put` would silently overwrite), so duplicates
 * can only arrive through an import payload — the check must run *before*
 * writing, because a duplicate is a corrupt backup, not a merge.
 */
export function findDuplicateIds(
  rows: ReadonlyArray<{ id?: unknown }>,
  table: StoreName | "backup" = "backup",
): DuplicateId[] {
  return findDuplicateKeys(rows, (row) => (typeof row.id === "string" ? row.id : undefined), table);
}

/** Generic duplicate scan keyed by `keyOf` (undefined keys are ignored). */
export function findDuplicateKeys<T>(
  rows: ReadonlyArray<T>,
  keyOf: (row: T) => string | undefined,
  table: StoreName | "backup",
): DuplicateId[] {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const key = keyOf(row);
    if (key === undefined) continue;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.entries()]
    .filter(([, count]) => count > 1)
    .map(([id, count]) => ({ table, id, count }));
}

export type AmountProblem = {
  table: StoreName;
  rowId: string;
  field: string;
  value: number;
};

const MONEY_FIELDS = [
  "amountMinor",
  "balanceMinor",
  "expectedAmountMinor",
  "actualAmountMinor",
  "myPortionMinor",
  "principalAmountMinor",
  "monthlyAmountMinor",
  "emiAmountMinor",
  "extraUnloggedAmountMinor",
  "priorAmountMinor",
  "currentValueMinor",
  "creditLimitMinor",
  "annualFeeMinor",
  "feeWaiverSpendTargetMinor",
  "feeAmountMinor",
] as const;

/** Negative or non-finite money values (`09` §6.5). */
export async function scanAmounts(db: PanamDatabase): Promise<AmountProblem[]> {
  const problems: AmountProblem[] = [];
  for (const table of [
    "accounts",
    "transactions",
    "lendingEntries",
    "splitAllocations",
    "recurringPayments",
    "recurringOccurrences",
    "investments",
    "investmentOccurrences",
    "creditCardEMIs",
    "emiInstallments",
    "loans",
    "loanInstallments",
    "cardPayments",
    "events",
  ] as const satisfies readonly StoreName[]) {
    const rows = (await db.table(table).toArray()) as Array<Record<string, unknown>>;
    for (const row of rows) {
      // Legitimate signed `adjustment` transactions (and their projected events)
      // carry signed amounts by design; they are NOT invalid monetary values.
      // Everything else must be a finite, non-negative number.
      const isAdjustment = row["type"] === "adjustment";
      for (const field of MONEY_FIELDS) {
        const value = row[field];
        if (value === undefined) continue;
        // Money is integer paise (`09` §7): non-finite, non-integer,
        // non-safe-integer or (where sign is disallowed) negative is invalid.
        // NOT invalid: legitimate signed `adjustment` `amountMinor`, AND
        // `accounts.balanceMinor` (bank overdraft / overpaid credit card /
        // signed account balance); those are separate legacy `balanceDiffs`.
        const invalidNumber =
          typeof value !== "number" || !Number.isFinite(value) || !Number.isSafeInteger(value);
        const signedOk = (isAdjustment && field === "amountMinor") || field === "balanceMinor";
        const invalidNegative = !invalidNumber && (value as number) < 0 && !signedOk;
        if (invalidNumber || invalidNegative) {
          problems.push({
            table,
            rowId: String(row.id),
            field,
            value: typeof value === "number" ? value : Number.NaN,
          });
        }
      }
    }
  }
  return problems;
}

export type EventsDrift = {
  /** Source ids that should project an event but have none. */
  missing: string[];
  /** Stored events with no matching source row/projection. */
  extra: string[];
};

/** Compares stored events with a fresh projection of the sources (D-01). */
export async function scanEventsDrift(ctx: RepoContext): Promise<EventsDrift> {
  const drafts = await collectEventDrafts(ctx);
  const expected = new Set(drafts.map((draft) => `${draft.sourceType}:${draft.sourceId}`));
  const stored = await ctx.db.events.toArray();
  const actual = new Set(stored.map((event) => `${event.sourceType}:${event.sourceId}`));

  return {
    missing: [...expected].filter((key) => !actual.has(key)),
    extra: [...actual].filter((key) => !expected.has(key)),
  };
}

export type BalanceDiff = {
  accountId: string;
  name: string;
  storedMinor: number;
  recomputedMinor: number;
  diffMinor: number;
};

/**
 * Recomputes every account balance from zero using `09` §7.3 semantics:
 * transaction legs (transfer-like rows use the expense/income leg pair) plus
 * each card payment's direct card delta (`05` §2.4).
 */
export async function recalculateBalances(db: PanamDatabase): Promise<BalanceDiff[]> {
  const accounts = await db.accounts.toArray();
  const byId = new Map(accounts.map((account) => [account.id, account] as const));
  const recomputed = new Map<string, number>(accounts.map((account) => [account.id, 0]));

  const add = (accountId: string, delta: number): void => {
    const current = recomputed.get(accountId);
    if (current === undefined) return;
    recomputed.set(accountId, current + delta);
  };

  const accountType = (accountId: string): AccountType => byId.get(accountId)?.type ?? "bank";

  for (const transaction of await db.transactions.toArray()) {
    // invalid monetary values are reported by `scanAmounts`; skip here so a
    // corrupt stored row cannot crash the read-only recomputation
    if (!Number.isSafeInteger(transaction.amountMinor)) continue;
    if (transaction.type !== "adjustment" && transaction.amountMinor < 0) continue;
    if (transaction.accountId) {
      const type: TransactionType = transaction.type;
      const delta = isTransferLike(type)
        ? balanceDelta(accountType(transaction.accountId), transaction.amountMinor, "expense")
        : balanceDelta(accountType(transaction.accountId), transaction.amountMinor, type);
      add(transaction.accountId, delta);
    }
    if (transaction.toAccountId && isTransferLike(transaction.type)) {
      add(
        transaction.toAccountId,
        balanceDelta(accountType(transaction.toAccountId), transaction.amountMinor, "income"),
      );
    }
  }

  for (const payment of await db.cardPayments.toArray()) {
    if (!payment.cardId || !Number.isSafeInteger(payment.amountMinor) || payment.amountMinor < 0)
      continue;
    add(payment.cardId, cardPaymentCardDelta(payment.amountMinor));
  }

  return accounts
    .map((account) => {
      const storedMinor = account.balanceMinor;
      const recomputedMinor = recomputed.get(account.id) ?? 0;
      return {
        accountId: account.id,
        name: account.name,
        storedMinor,
        recomputedMinor,
        diffMinor: storedMinor - recomputedMinor,
      };
    })
    .filter((diff) => diff.diffMinor !== 0);
}

export type IntegrityReport = {
  orphans: OrphanRef[];
  duplicateIds: DuplicateId[];
  amountProblems: AmountProblem[];
  eventsDrift: EventsDrift;
  /** Non-zero only where a balance was set/edited manually (`09` §16.3). */
  balanceDiffs: BalanceDiff[];
  /** True when no orphan, duplicate, amount or drift problem exists. */
  ok: boolean;
};

/** Runs every scan in one pass (`/health`, `09` §6.5). */
export async function runIntegrityCheck(ctx: RepoContext): Promise<IntegrityReport> {
  const { db } = ctx;
  const [orphans, amountProblems, eventsDrift, balanceDiffs] = await Promise.all([
    scanOrphans(db),
    scanAmounts(db),
    scanEventsDrift(ctx),
    recalculateBalances(db),
  ]);

  const duplicateIds: DuplicateId[] = [];
  for (const table of [
    "accounts",
    "categories",
    "transactions",
    "people",
    "lendingEntries",
    "splitAllocations",
    "recurringPayments",
    "recurringOccurrences",
    "investments",
    "investmentOccurrences",
    "creditCardEMIs",
    "emiInstallments",
    "loans",
    "loanInstallments",
    "cardPayments",
    "events",
  ] as const satisfies readonly StoreName[]) {
    const rows = (await db.table(table).toArray()) as Array<{ id?: unknown }>;
    duplicateIds.push(...findDuplicateIds(rows, table));
  }
  // Two events projecting the same source row would double-count it (D-01).
  duplicateIds.push(
    ...findDuplicateKeys(
      await db.events.toArray(),
      (event) => `${event.sourceType}:${event.sourceId}`,
      "events",
    ),
  );

  return {
    orphans,
    duplicateIds,
    amountProblems,
    eventsDrift,
    balanceDiffs,
    ok:
      orphans.length === 0 &&
      duplicateIds.length === 0 &&
      amountProblems.length === 0 &&
      eventsDrift.missing.length === 0 &&
      eventsDrift.extra.length === 0,
  };
}
