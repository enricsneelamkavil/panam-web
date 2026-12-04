import { z } from "zod";

import { isLocalDate } from "../../domain/dates";
import { creditCardDue, flowTotals, netWorthBreakdown } from "../../domain/services/aggregation";
import { emiRemainingAmountMinor } from "../../domain/services/emi";
import { loanRemainingAmountMinor } from "../../domain/services/loan";
import { outstandingMinor } from "../../domain/services/lending";
import { sortedStringify } from "../backup/json";
import { parseV2Backup, type BackupEntities } from "../backup/v2";
import type { ImportBatch, JobRun, Settings } from "../../domain/models/supporting";

export const WORKSPACE_LIMIT = 4 * 1024 * 1024;

export const workspaceTables = {
  accounts: "accounts",
  categories: "categories",
  people: "people",
  transactions: "transactions",
  lendingEntries: "lending_entries",
  splitAllocations: "split_allocations",
  recurringPayments: "recurring_payments",
  recurringOccurrences: "recurring_occurrences",
  investments: "investments",
  investmentOccurrences: "investment_occurrences",
  creditCardEMIs: "credit_card_emis",
  emiInstallments: "emi_installments",
  loans: "loans",
  loanInstallments: "loan_installments",
  cardPayments: "card_payments",
} satisfies Record<keyof BackupEntities, string>;

const id = z.string().min(1);
const date = z.string().refine(isLocalDate);
const instant = z.number().int();
const support = z.strictObject({
  version: z.literal(1),
  backup: z.unknown(),
  importBatches: z.array(
    z.strictObject({
      id,
      kind: z.enum(["email", "statement", "demat"]),
      status: z.enum(["fetching", "review", "done", "failed", "expired"]),
      createdAt: instant,
      sourceLabel: z.string(),
      error: z.string().optional(),
    }),
  ),
  importCandidates: z.array(
    z.strictObject({
      id,
      batchId: id,
      kind: z.enum(["transaction", "statementLine", "holding"]),
      status: z.enum(["pending", "accepted", "rejected", "edited"]),
      fingerprint: z.string(),
      payload: z.json(),
      createdAt: instant,
    }),
  ),
  jobRuns: z.array(
    z.strictObject({
      id,
      lastRunAt: instant.optional(),
      lastRunLocalDate: date.optional(),
      lastResult: z.enum(["ok", "error", "skipped"]),
      error: z.string().optional(),
    }),
  ),
  syncLog: z.array(
    z.strictObject({
      id,
      entity: z.string(),
      entityId: id,
      op: z.enum(["upsert", "delete"]),
      at: instant,
      deviceId: z.string(),
    }),
  ),
});

export type Workspace = Omit<z.infer<typeof support>, "backup" | "importBatches" | "jobRuns"> & {
  importBatches: ImportBatch[];
  jobRuns: JobRun[];
  backup: BackupEntities & { settings: Settings };
};

function ordered<T extends { id: string }>(rows: T[]): T[] {
  const ordered = [...rows].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (let i = 1; i < ordered.length; i++) {
    if (ordered[i]!.id === ordered[i - 1]!.id) throw new Error("Duplicate workspace record ID.");
  }
  return ordered;
}

export function validateWorkspace(value: unknown): Workspace {
  const { backup, ...extra } = support.parse(value);
  if (!backup || typeof backup !== "object" || Array.isArray(backup))
    throw new Error("Workspace backup is missing.");
  const parsed = parseV2Backup({
    ...backup,
    schemaVersion: 2,
    exportedAt: 0,
    deviceId: "cloud-workspace",
  });
  if (!parsed.ok) throw new Error(parsed.error.message);
  const entities = parsed.value.entities;
  for (const key of Object.keys(workspaceTables) as (keyof BackupEntities)[]) {
    entities[key].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    for (const row of entities[key]) {
      id.parse(row.id);
      for (const [field, entry] of Object.entries(row)) {
        if ((field === "date" || field.endsWith("Date")) && !date.safeParse(entry).success) {
          throw new Error(`Invalid calendar date in ${key}.`);
        }
      }
    }
  }
  const accounts = new Set(entities.accounts.map((row) => row.id));
  for (const row of entities.transactions) {
    for (const method of row.additionalPaymentMethods ?? []) {
      if (method.accountId !== undefined && !accounts.has(method.accountId)) {
        throw new Error("A transaction payment method references a missing account.");
      }
    }
  }
  const batches = new Set(extra.importBatches.map((row) => row.id));
  if (extra.importCandidates.some((row) => !batches.has(row.batchId))) {
    throw new Error("An import candidate references a missing batch.");
  }
  return {
    ...extra,
    backup: { ...entities, settings: parsed.value.settings },
    importBatches: ordered(
      extra.importBatches.map(({ error, ...row }) => ({
        ...row,
        ...(error === undefined ? {} : { error }),
      })),
    ),
    importCandidates: ordered(extra.importCandidates),
    jobRuns: ordered(
      extra.jobRuns.map(({ error, lastRunAt, lastRunLocalDate, ...row }) => ({
        ...row,
        ...(error === undefined ? {} : { error }),
        ...(lastRunAt === undefined ? {} : { lastRunAt }),
        ...(lastRunLocalDate === undefined ? {} : { lastRunLocalDate }),
      })),
    ),
    syncLog: ordered(extra.syncLog),
  };
}

export function workspaceText(workspace: Workspace) {
  return sortedStringify(workspace);
}

export function workspaceReport(workspace: Workspace) {
  const { backup } = workspace;
  const accounts = backup.accounts.filter((row) => row.deletedAt === undefined);
  const transactions = backup.transactions.filter((row) => row.deletedAt === undefined);
  const lending = backup.lendingEntries.filter((row) => row.deletedAt === undefined);
  return {
    counts: {
      ...Object.fromEntries(
        Object.keys(workspaceTables).map((key) => [
          key,
          backup[key as keyof BackupEntities].length,
        ]),
      ),
      settings: 1,
      importBatches: workspace.importBatches.length,
      importCandidates: workspace.importCandidates.length,
      jobRuns: workspace.jobRuns.length,
      syncLog: workspace.syncLog.length,
      artwork:
        backup.accounts.reduce(
          (total, row) => total + Number(!!row.logoImage) + Number(!!row.cardArtwork),
          0,
        ) + Object.keys(backup.settings.upiLogos ?? {}).length,
    },
    balances: accounts.map(({ id, balanceMinor }) => ({ id, balanceMinor })),
    netWorth: netWorthBreakdown(accounts),
    cardDue: creditCardDue(accounts),
    outstandingLending: backup.people
      .filter((row) => row.deletedAt === undefined)
      .map(({ id }) => ({
        id,
        amountMinor: outstandingMinor(lending.filter((entry) => entry.personId === id)),
      })),
    loans: backup.loans
      .filter((row) => row.deletedAt === undefined)
      .map((row) => ({
        id: row.id,
        remainingMinor: loanRemainingAmountMinor(
          row,
          backup.loanInstallments.filter(
            (item) => item.parentId === row.id && item.deletedAt === undefined,
          ),
        ),
      })),
    cardEmis: backup.creditCardEMIs
      .filter((row) => row.deletedAt === undefined)
      .map((row) => ({
        id: row.id,
        remainingMinor: emiRemainingAmountMinor(
          row,
          backup.emiInstallments.filter(
            (item) => item.parentId === row.id && item.deletedAt === undefined,
          ),
        ),
      })),
    flow: flowTotals(transactions),
  };
}
