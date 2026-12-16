import { z } from "zod";

import { isLocalDate } from "../../domain/dates";
import { creditCardDue, flowTotals, netWorthBreakdown } from "../../domain/services/aggregation";
import { emiRemainingAmountMinor } from "../../domain/services/emi";
import { loanRemainingAmountMinor } from "../../domain/services/loan";
import { outstandingMinor } from "../../domain/services/lending";
import { sortedStringify } from "../backup/json";
import { parseV2Backup, type BackupEntities } from "../backup/v2";
import { portableSettings } from "../settings-boundary";
import type { ImportBatch, JobRun, Settings } from "../../domain/models/supporting";

export const WORKSPACE_LIMIT = 4 * 1024 * 1024;

import { workspaceTables } from "./workspace-tables";

export { workspaceTables };

const id = z.string().min(1);
const date = z.string().refine(isLocalDate);
const instant = z.number().int();
export const support = z.strictObject({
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

/** Masked last-four digits: exactly four digits, never a full account or card number. */
const maskedDigits = /^\d{4}$/;

/**
 * Backend boundary validation for owner-confirmed account mappings (FI2.6).
 *
 * Validates the mapping structure and the target relationship against the postimage's
 * accounts (accounts created in the same operation count). An established mapping whose
 * target account was later deleted remains stored but is not authorized here: a missing
 * target fails validation rather than being silently remapped. An existing target must be
 * compatible with the mapping's account type.
 */
export function validateAccountMappings(
  mappings: readonly {
    id: string;
    sourceKey: string;
    institution: string | null;
    accountType: string;
    lastFourDigits: string | null;
    targetAccountId: string;
  }[],
  accountTypes: Map<string, string>,
): void {
  const seenIds = new Set<string>();
  const seenKeys = new Set<string>();
  for (const mapping of mappings) {
    if (!mapping.id || typeof mapping.id !== "string") {
      throw new Error("An account mapping has an invalid stable id.");
    }
    if (seenIds.has(mapping.id)) throw new Error("Duplicate account mapping id.");
    seenIds.add(mapping.id);
    if (typeof mapping.sourceKey !== "string" || mapping.sourceKey.length === 0) {
      throw new Error("An account mapping has an invalid source key.");
    }
    if (seenKeys.has(mapping.sourceKey)) throw new Error("Conflicting duplicate account mapping source key.");
    seenKeys.add(mapping.sourceKey);
    if (mapping.lastFourDigits !== null && !maskedDigits.test(String(mapping.lastFourDigits))) {
      throw new Error("An account mapping carries invalid masked digits.");
    }
    const expectedKey = `${String(mapping.institution ?? "").trim().toLowerCase()}|${mapping.accountType}|${mapping.lastFourDigits ?? ""}`;
    if (mapping.sourceKey !== expectedKey) {
      throw new Error("An account mapping source key is not consistent with its evidence.");
    }
    const targetType = accountTypes.get(mapping.targetAccountId);
    if (targetType === undefined) {
      throw new Error("An account mapping references a missing target account.");
    }
    if (targetType !== mapping.accountType) {
      throw new Error("An account mapping targets an incompatible account type.");
    }
  }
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
  const accountTypes = new Map(entities.accounts.map((row) => [row.id, row.type]));
  for (const row of entities.transactions) {
    for (const method of row.additionalPaymentMethods ?? []) {
      if (method.accountId !== undefined && !accounts.has(method.accountId)) {
        throw new Error("A transaction payment method references a missing account.");
      }
    }
  }
  // FI2.6 backend boundary: authorize every owner-confirmed account mapping against the
  // postimage (accounts created in the same operation count). Structure, duplicates and
  // target relationships are validated here; V2 schema validation alone is not sufficient
  // evidence of backend relationship authorization.
  validateAccountMappings(parsed.value.settings.accountMappings, accountTypes);
  // FI2.7 backend boundary: authorize every owner-confirmed payment mapping against the
  // postimage using the same validation (distinct settings key, distinct payment identity).
  validateAccountMappings(parsed.value.settings.paymentMappings, accountTypes);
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

export function ownerWorkspace(workspace: Workspace): Workspace {
  return {
    ...workspace,
    backup: { ...workspace.backup, settings: portableSettings(workspace.backup.settings) },
    jobRuns: [],
  };
}

/** Preserve revision-zero checksums for workspaces created before shared limits. */
export function workspaceText(workspace: Workspace, legacyJobs = false) {
  const { creditLimitGroups = [], ...backup } = workspace.backup;
  const portable = legacyJobs ? workspace : ownerWorkspace(workspace);
  return sortedStringify({
    ...portable,
    backup: {
      ...backup,
      settings: portable.backup.settings,
      ...(creditLimitGroups.length && { creditLimitGroups }),
    },
  });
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
