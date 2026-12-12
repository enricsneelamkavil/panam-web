/**
 * Backup application — one transaction, all or nothing (`10` Phase 2).
 *
 * `applyParsedBackup` runs the whole restore inside a single Dexie `rw`
 * transaction over every store (the same scope repositories use, so the
 * nested `rebuildEvents`/settings calls join it rather than opening their
 * own): clear → batched insert → rebuild `events` → settings. A throw (or
 * a killed tab) aborts the transaction, so the database is never left with
 * partial data — the criterion behind "killing the tab mid-import".
 *
 * Validation has already happened (`parseV1Backup`/`parseV2Backup` run
 * fully before this module is reached), which is why nothing here inspects
 * row contents: it only writes what a parser vouched for.
 *
 * Progress callbacks run synchronously inside the transaction and must not
 * throw — a throwing callback aborts the import (data stays untouched).
 * Quota failures are recognised and reported as `import.quota-exceeded`.
 */

import { err, ok, validationError, type AppError, type Result } from "@/lib/result";

import { ENTITY_STORES, EVENT_STORE, type PanamDatabase, type StoreName } from "../db/schema";
import { rebuildEvents } from "../repositories/events";
import { createRepoContext, write } from "../repositories/run";
import { settingsRepository } from "../repositories/settings";
import type { ParsedV1Backup, V1ParseReport } from "./v1-codec";
import type { ParsedV2Backup } from "./v2";

/** Rows are written in chunks so one oversized request cannot abort the tx. */
export const BATCH_SIZE = 5000;

export type ParsedBackup =
  | { readonly version: 1; readonly data: ParsedV1Backup }
  | { readonly version: 2; readonly data: ParsedV2Backup };

export type ImportProgress = {
  phase: "clear" | "insert" | "events" | "settings";
  table: StoreName;
  /** Rows handled so far (or stores cleared, for `clear`). */
  done: number;
  total: number;
};

export type ApplyOptions = {
  /** Synchronous progress feed; runs inside the transaction — must not throw. */
  onProgress?: (progress: ImportProgress) => void;
  /** Clock for rebuilt events/settings timestamps (tests pin this). */
  now?: () => number;
  /** Device identity stamped on rebuilt events. */
  deviceId?: string;
};

export type ImportReport = {
  version: 1 | 2;
  /** Rows written per entity table. */
  counts: Record<string, number>;
  eventsRebuilt: number;
  settingsApplied: "lists" | "owner preferences" | "none";
  /** v1: defaulted fields, unsupported keys, dangling refs (`09` §14.1). */
  parse: V1ParseReport | null;
};

export async function applyParsedBackup(
  db: PanamDatabase,
  parsed: ParsedBackup,
  options: ApplyOptions = {},
): Promise<Result<ImportReport>> {
  const ctx = createRepoContext(db, {
    now: options.now ?? (() => Date.now()),
    deviceId: options.deviceId ?? "import",
  });
  const { entities } = parsed.data;
  const counts: Record<string, number> = {};
  for (const table of ENTITY_STORES) counts[table] = entities[table].length;
  const grandTotal = Object.values(counts).reduce((sum, count) => sum + count, 0);

  try {
    const eventsRebuilt = await write(ctx, () =>
      applyParsedBackupCore(db, parsed, ctx, options, grandTotal),
    );
    return ok({
      version: parsed.version,
      counts,
      eventsRebuilt,
      settingsApplied: settingsAppliedFor(parsed),
      parse: parsed.version === 1 ? parsed.data.report : null,
    });
  } catch (thrown) {
    // The transaction aborted: existing data is untouched.
    if (isAppError(thrown)) return err(thrown);
    return err(isQuotaError(thrown) ? quotaFailure() : writeFailure(thrown));
  }
}

export function settingsAppliedFor(parsed: ParsedBackup): ImportReport["settingsApplied"] {
  if (parsed.version === 2) return "owner preferences";
  if (parsed.data.settingsLists) return "lists";
  return "none";
}

/**
 * Core apply. **Does NOT open a transaction and does NOT catch** — caller runs
 * it inside ONE `write()`; any throw aborts the whole transaction. (Used by
 * `applyParsedBackup` and by the atomic `restoreParsed`.)
 */
export async function applyParsedBackupCore(
  db: PanamDatabase,
  parsed: ParsedBackup,
  ctx: ReturnType<typeof createRepoContext>,
  options: ApplyOptions,
  grandTotal: number,
): Promise<number> {
  const { entities } = parsed.data;
  const progress = options.onProgress;
  let cleared = 0;
  const clearTotal = ENTITY_STORES.length + 1;
  for (const table of [...ENTITY_STORES, EVENT_STORE]) {
    await db.table(table).clear();
    cleared += 1;
    progress?.({ phase: "clear", table, done: cleared, total: clearTotal });
  }

  // FP-AC-003: restoring a backup must not create more than one cash account.
  const cashCount = entities.accounts.filter((account) => account.type === "cash").length;
  if (cashCount > 1) {
    throw validationError("account.cash-exists", "Only one cash account is allowed.", "accounts");
  }

  let done = 0;
  for (const table of ENTITY_STORES) {
    const rows = entities[table];
    for (let start = 0; start < rows.length; start += BATCH_SIZE) {
      await db.table(table).bulkPut(rows.slice(start, start + BATCH_SIZE));
      done += Math.min(BATCH_SIZE, rows.length - start);
      progress?.({ phase: "insert", table, done, total: grandTotal });
    }
  }

  const { inserted } = await rebuildEvents(ctx);
  progress?.({ phase: "events", table: EVENT_STORE, done: inserted, total: inserted });

  if (parsed.version === 2) {
    await settingsRepository(ctx).applyOwner(parsed.data.settings);
    progress?.({ phase: "settings", table: "settings", done: 1, total: 1 });
    return inserted;
  }
  if (parsed.data.settingsLists) {
    await settingsRepository(ctx).applyV1Lists(parsed.data.settingsLists);
    progress?.({ phase: "settings", table: "settings", done: 1, total: 1 });
  }
  return inserted;
}

function isQuotaError(thrown: unknown): boolean {
  if (!(thrown instanceof Error)) return false;
  return thrown.name === "QuotaExceededError" || /\bquota\b/i.test(thrown.message);
}

function quotaFailure(): AppError {
  return {
    kind: "import",
    code: "import.quota-exceeded",
    message:
      "There is not enough storage space to restore this backup. Free some space and try again.",
  };
}

function writeFailure(thrown: unknown): AppError {
  const detail = thrown instanceof Error ? thrown.message : String(thrown);
  return {
    kind: "import",
    code: "import.write-failed",
    message: `The backup could not be written (${detail}). Existing data was not changed.`,
  };
}

function isAppError(thrown: unknown): thrown is AppError {
  return (
    typeof thrown === "object" &&
    thrown !== null &&
    "kind" in thrown &&
    "code" in thrown &&
    "message" in thrown
  );
}
