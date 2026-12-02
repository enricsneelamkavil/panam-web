/**
 * Restore — D-07, `09` §6.5, `10` Phase 2. **Checkpoint 2B.1: single atomic
 * transaction; NO post-commit rollback.**
 *
 * Procedure:
 * 1. **Parse first.** `parseBackupJson` validates the whole file (v1
 *    permissive-with-report, v2 strict; strict monetary validation for v2
 *    BEFORE any write) before anything is touched.
 * 2. **ONE all-store read-write transaction** (`write(ctx, ALL_STORES)`):
 *    clear → insert → rebuild `events` → settings → **structural
 *    verification INSIDE** (per-table counts, settings, orphan scan, duplicate
 *    ids, `events` drift; `scanAmounts`/`balanceDiffs` NOT failing) → optional
 *    `verifyAfter` INSIDE. Verification reads a consistent state; no concurrent
 *    `rw` from another tab can commit during it.
 * 3. **Any failure aborts** the transaction; nothing commits; existing
 *    financial data intact; **NO rollback** (`rollbackTo` removed); no
 *    rollback can overwrite unrelated/concurrent changes. `snapshotDatabase`
 *    retained for consistent reads.
 *
 * Structural problems FAIL; **amount + balance findings remain informational**
 * (`09` §6.5). `verifyAfter` runs inside `rw`, must only read IndexedDB /
 * be synchronous (no external async; `write` rules); throwing aborts.
 */

import { err, ok, type AppError, type Result } from "@/lib/result";

import { ENTITY_STORES, EVENT_STORE, type PanamDatabase, type StoreName } from "../db/schema";
import { runIntegrityCheck, type IntegrityReport } from "../repositories/integrity";
import { createRepoContext, write } from "../repositories/run";
import {
  applyParsedBackupCore,
  settingsAppliedFor,
  type ApplyOptions,
  type ImportReport,
  type ParsedBackup,
} from "./import";
import { parseV1Backup } from "./v1-codec";
import { parseV2Backup } from "./v2";

/** Every store a restore rewrites (entities, projection, settings). */
const SNAPSHOT_STORES = [
  ...ENTITY_STORES,
  EVENT_STORE,
  "settings",
] as const satisfies readonly StoreName[];

export type DatabaseSnapshot = {
  /** D-07: the current DB captured as an in-memory export. */
  rows: Record<string, unknown[]>;
};

export type RestoreOptions = ApplyOptions & {
  /**
   * Extra check; **runs inside the restore `rw`**; throwing **aborts** (nothing
   * commits; no rollback). Must only read IndexedDB / be synchronous (no
   * external async; `write` rules). Callers assert app-level invariants.
   */
  verifyAfter?: (db: PanamDatabase) => Promise<void> | void;
};

export type RestoreReport = ImportReport & {
  /** Post-restore scan; `amountProblems`/`balanceDiffs` are informational. */
  integrity: IntegrityReport;
};

/* ------------------------------------------------------------------ */
/* Public entries                                                      */
/* ------------------------------------------------------------------ */

/** Detects the version (v1 or v2) and restores the file. */
export async function restoreBackup(
  db: PanamDatabase,
  input: unknown,
  options: RestoreOptions = {},
): Promise<Result<RestoreReport>> {
  const parsed = parseBackupJson(input);
  if (!parsed.ok) return parsed;
  return restoreParsed(db, parsed.value, options);
}

/** The `10` Phase 2 v1 importer: accepts only `version: 1` files. */
export async function importV1Backup(
  db: PanamDatabase,
  input: unknown,
  options: RestoreOptions = {},
): Promise<Result<RestoreReport>> {
  const parsed = parseBackupJson(input, 1);
  if (!parsed.ok) return parsed;
  return restoreParsed(db, parsed.value, options);
}

/** Strict v2 entry; accepts only `schemaVersion: 2` files. */
export async function importV2Backup(
  db: PanamDatabase,
  input: unknown,
  options: RestoreOptions = {},
): Promise<Result<RestoreReport>> {
  const parsed = parseBackupJson(input, 2);
  if (!parsed.ok) return parsed;
  return restoreParsed(db, parsed.value, options);
}

/* ------------------------------------------------------------------ */
/* Version detection / parse                                           */
/* ------------------------------------------------------------------ */

export function parseBackupJson(
  input: unknown,
  version: 1 | 2 | "detect" = "detect",
): Result<ParsedBackup> {
  let json = input;
  if (typeof json === "string") {
    try {
      json = JSON.parse(json);
    } catch {
      return err(invalid("Backup file is not valid JSON."));
    }
  }
  if (typeof json !== "object" || json === null || Array.isArray(json)) {
    return err(invalid("Backup file is not a JSON object."));
  }

  const marker = json as { version?: unknown; schemaVersion?: unknown };
  const wantsV2 = version === 2 || (version === "detect" && marker.schemaVersion !== undefined);
  if (wantsV2) {
    if (marker.schemaVersion !== 2) {
      return err(unsupported("schemaVersion", marker.schemaVersion, 2));
    }
    const parsed = parseV2Backup(json);
    return parsed.ok ? ok({ version: 2, data: parsed.value }) : parsed;
  }

  if (version === "detect" || version === 1) {
    if (marker.version !== 1) {
      return err(unsupported("version", marker.version, 1));
    }
    const parsed = parseV1Backup(json);
    return parsed.ok ? ok({ version: 1, data: parsed.value }) : parsed;
  }

  return err(unsupported("schemaVersion", marker.schemaVersion, 2));
}

function invalid(message: string): AppError {
  return { kind: "import", code: "import.invalid-backup", message, field: "" };
}

function unsupported(field: string, value: unknown, expected: 1 | 2): AppError {
  const seen = value === undefined ? "no version field" : `version ${String(value)}`;
  return {
    kind: "import",
    code: "import.unsupported-version",
    message: `Backup has ${seen}; this import expects ${expected === 1 ? "version 1" : "schemaVersion 2"}.`,
    field,
  };
}

/* ------------------------------------------------------------------ */
/* Snapshot → apply → validate → (rollback)                            */
/* ------------------------------------------------------------------ */

async function restoreParsed(
  db: PanamDatabase,
  parsed: ParsedBackup,
  options: RestoreOptions,
): Promise<Result<RestoreReport>> {
  // Parse-first has already happened. Everything below runs inside ONE
  // all-store read-write transaction (snapshot+replacement+verification),
  // so verification sees a consistent state and NO concurrent `rw` from
  // another tab can commit during restoration. Any failure ABORTS the single
  // transaction: existing financial data is left intact and NO rollback runs.
  const ctx = createRepoContext(db, {
    now: options.now ?? (() => Date.now()),
    deviceId: options.deviceId ?? "import",
  });
  const counts: Record<string, number> = {};
  for (const table of ENTITY_STORES) counts[table] = parsed.data.entities[table].length;
  const grandTotal = Object.values(counts).reduce((sum, count) => sum + count, 0);

  try {
    const result = await write(ctx, async () => {
      const eventsRebuilt = await applyParsedBackupCore(db, parsed, ctx, options, grandTotal);
      const applied: ImportReport = {
        version: parsed.version,
        counts,
        eventsRebuilt,
        settingsApplied: settingsAppliedFor(parsed),
        parse: parsed.version === 1 ? parsed.data.report : null,
      };
      // Structural verification INSIDE the transaction on consistent state.
      const verified = await verifyRestore(db, applied, options);
      if (!verified.ok) throw new RestoreAbort(verified.error);
      // Optional caller invariant, INSIDE the transaction; throwing aborts.
      // Must only read IndexedDB / be synchronous (no external async; see `write`).
      try {
        await options.verifyAfter?.(db);
      } catch (thrown) {
        throw new RestoreAbort(
          verifyFailed(
            `Restore verification failed (${thrown instanceof Error ? thrown.message : String(thrown)}).`,
          ),
        );
      }
      return { ...applied, integrity: verified.value };
    });
    return ok(result);
  } catch (thrown) {
    // single transaction aborted; nothing persisted; NO rollback-to-snapshot.
    if (thrown instanceof RestoreAbort) return err(thrown.error);
    if (isQuotaError(thrown)) return err(quotaExceeded());
    // apply-phase failure OR verification read failure: aborted, untouched.
    return err(applyError(thrown));
  }
}

class RestoreAbort extends Error {
  constructor(readonly error: AppError) {
    super(error.message);
    this.name = "RestoreAbort";
  }
}

function verifyFailed(message: string): AppError {
  return { kind: "import", code: "import.verify-failed", message };
}

function isQuotaError(thrown: unknown): boolean {
  if (!(thrown instanceof Error)) return false;
  return thrown.name === "QuotaExceededError" || /\bquota\b/i.test(thrown.message);
}

function quotaExceeded(): AppError {
  return {
    kind: "import",
    code: "import.quota-exceeded",
    message:
      "There is not enough storage space to restore this backup. Free some space and try again.",
  };
}

function applyError(thrown: unknown): AppError {
  const detail = thrown instanceof Error ? thrown.message : String(thrown);
  return {
    kind: "import",
    code: "import.write-failed",
    message: `The backup could not be written (${detail}). Existing data was not changed.`,
  };
}

/** Captures every store a restore can modify in one consistent read. */
export async function snapshotDatabase(db: PanamDatabase): Promise<DatabaseSnapshot> {
  const rows = await db.transaction("r", [...SNAPSHOT_STORES], async () => {
    const captured: Record<string, unknown[]> = {};
    for (const table of SNAPSHOT_STORES) {
      captured[table] = await db.table(table).toArray();
    }
    return captured;
  });
  return { rows };
}

/** D-07's "re-import the snapshot": clear and write the captured rows back. */
// NOTE (Checkpoint 2B.1): there is intentionally NO `rollbackTo`.
// `restoreParsed` runs snapshot+replacement+structural verification inside ONE
// all-store `rw`; on any failure the transaction is aborted and existing
// financial data is left intact — no post-commit rollback, so no rollback can
// overwrite concurrently committed unrelated changes. `snapshotDatabase` is
// kept for consistent reads / callers; `DatabaseSnapshot` for that.

/**
 * Post-commit validation. Structural problems (counts, orphans, duplicate
 * ids, projection drift) fail the restore; `amountProblems` and
 * `balanceDiffs` are returned as informational findings only.
 */
async function verifyRestore(
  db: PanamDatabase,
  report: ImportReport,
  options: RestoreOptions,
): Promise<Result<IntegrityReport>> {
  try {
    for (const table of ENTITY_STORES) {
      const actual = await db.table(table).count();
      if (actual !== report.counts[table]) {
        return err({
          kind: "import",
          code: "import.verify-failed",
          message: `Restore verification failed: ${table} holds ${actual} rows, expected ${String(report.counts[table])}.`,
          field: table,
        });
      }
    }
    if (report.settingsApplied !== "none" && !(await db.settings.get("app"))) {
      return err({
        kind: "import",
        code: "import.verify-failed",
        message: "Restore verification failed: the settings row is missing.",
        field: "settings",
      });
    }

    const integrity = await runIntegrityCheck(
      createRepoContext(db, {
        now: options.now ?? (() => Date.now()),
        deviceId: options.deviceId ?? "import",
      }),
    );
    const structural =
      integrity.orphans.length +
      integrity.duplicateIds.length +
      integrity.eventsDrift.missing.length +
      integrity.eventsDrift.extra.length;
    if (structural > 0) {
      return err({
        kind: "import",
        code: "import.verify-failed",
        message:
          `Restore verification failed: ${integrity.orphans.length} orphaned references, ` +
          `${integrity.duplicateIds.length} duplicate ids, ` +
          `${integrity.eventsDrift.missing.length + integrity.eventsDrift.extra.length} drifted events.`,
      });
    }

    return ok(integrity);
  } catch (thrown) {
    return err({
      kind: "import",
      code: "import.verify-failed",
      message: `Restore verification failed (${thrown instanceof Error ? thrown.message : String(thrown)}).`,
    });
  }
}
