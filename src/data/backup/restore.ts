/**
 * Restore with snapshot + rollback — D-07, `09` §6.5, `10` Phase 2.
 *
 * Procedure, exactly as `09` §6.5 documents it:
 *
 * 1. **Parse first.** `parseBackupJson` validates the whole file (v1
 *    permissive-with-report, v2 strict) before anything is touched, so a
 *    corrupt backup is rejected with a field-level error and existing data
 *    stays untouched — no snapshot needed for a parse failure.
 * 2. **Snapshot** every store the restore can modify to an in-memory export
 *    (one read-only transaction, so it is consistent).
 * 3. **Apply** in one transaction (`applyParsedBackup`): clear → insert →
 *    rebuild `events` → settings. A failure here means the transaction
 *    aborted — the database is already untouched, so no rollback runs.
 * 4. **Validate** after commit: per-table counts, orphan scan, duplicate
 *    ids, `events` drift, plus an optional caller hook (`verifyAfter`, used
 *    to compare totals against the source app). Amount and balance findings
 *    are reported but never fail a restore: signed `adjustment` amounts and
 *    manually edited balances are legitimate data (`09` §6.5 reports them
 *    on the health page instead).
 * 5. **Roll back** to the snapshot when step 4 fails (D-07: "on failure
 *    re-import the snapshot").
 */

import { err, ok, type AppError, type Result } from "@/lib/result";

import {
  ENTITY_STORES,
  EVENT_STORE,
  type PanamDatabase,
  type StoreName,
} from "../db/schema";
import { runIntegrityCheck, type IntegrityReport } from "../repositories/integrity";
import { createRepoContext, write } from "../repositories/run";
import {
  applyParsedBackup,
  BATCH_SIZE,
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
   * Extra post-commit check; throwing rolls the restore back. Callers use
   * it to assert app-level invariants (e.g. totals before vs after).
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
  const snapshot = await snapshotDatabase(db);

  const applied = await applyParsedBackup(db, parsed, options);
  // The transaction aborted: the database is untouched — no rollback needed.
  if (!applied.ok) return applied;

  const verified = await verifyRestore(db, applied.value, options);
  if (!verified.ok) {
    const rolledBack = await rollbackTo(db, snapshot);
    if (!rolledBack.ok) return rolledBack;
    return err(verified.error);
  }

  return ok({ ...applied.value, integrity: verified.value });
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
export async function rollbackTo(
  db: PanamDatabase,
  snapshot: DatabaseSnapshot,
): Promise<Result<void>> {
  const ctx = createRepoContext(db);
  try {
    await write(ctx, async () => {
      for (const table of SNAPSHOT_STORES) {
        const target = db.table(table);
        await target.clear();
        const rows = snapshot.rows[table] ?? [];
        for (let start = 0; start < rows.length; start += BATCH_SIZE) {
          await target.bulkPut(rows.slice(start, start + BATCH_SIZE));
        }
      }
    });
    return ok(undefined);
  } catch {
    return err({
      kind: "import",
      code: "import.rollback-failed",
      message:
        "The restore failed and the previous data could not be restored automatically. Reload before making changes.",
    });
  }
}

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

    await options.verifyAfter?.(db);
    return ok(integrity);
  } catch (thrown) {
    return err({
      kind: "import",
      code: "import.verify-failed",
      message: `Restore verification failed (${thrown instanceof Error ? thrown.message : String(thrown)}).`,
    });
  }
}
