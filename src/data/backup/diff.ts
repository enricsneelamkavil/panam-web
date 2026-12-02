/**
 * Structural diff for backup round-trips — `09` §14.3, `10` Phase 2.
 *
 * Two comparisons back the acceptance criteria:
 *
 * - `diffEntities` compares **domain rows** (original state vs rows read
 *   back after a restore) field by field, excluding exactly the documented
 *   defaults of `09` §14.1 plus the metadata v1 cannot carry. Anything
 *   outside that list fails the "export v1 → re-import" criterion, and the
 *   returned entries *are* the list the report must show.
 * - `diffJson` compares two JSON documents (an iOS fixture vs the re-export
 *   of its import, `09` §14.3 golden test), matching object arrays by their
 *   identity key so row order (insertion vs primary-key) never matters.
 *
 * Values are rendered as JSON so a difference is printable without leaking
 * anything the caller did not already have.
 */

import type { MoneyEvent } from "@/domain/models/entities";

export type EntityDifference = {
  table: string;
  /** Row identity: `id`, or the caller's `keyOf` (events use their source). */
  row: string;
  /** Field name; whole-row appear/disappear use `(missing)`/`(added)`. */
  field: string;
  before: string;
  after: string;
};

export type DiffRow = { id: string };

export type RowDiffOptions<T extends DiffRow> = {
  /** Fields skipped for this table (documented defaults). */
  ignore: ReadonlySet<string>;
  /** Row identity when it is not `id` (events: `sourceType:sourceId`). */
  keyOf?: (row: T) => string;
};

/**
 * The `09` §14.1 default map plus what v1 structurally cannot carry, as
 * per-table field sets. Accounts/people keep their source-backed
 * `createdAt` in the comparison (it round-trips through the file); every
 * other table's `createdAt` is synthesised from `exportedAt`.
 */
export const V1_ROUND_TRIP_IGNORES: Readonly<Record<string, ReadonlySet<string>>> = {
  accounts: new Set(["statementFetchDay", "updatedAt", "deviceId"]),
  categories: new Set(["colorIndex", "updatedAt", "deviceId"]),
  people: new Set(["updatedAt", "deviceId"]),
  transactions: new Set([
    "createdAt",
    "updatedAt",
    "deviceId",
    "paymentMethodsRaw",
    "additionalPaymentMethods",
    "paidByPersonId",
    "refundedTransactionId",
  ]),
  recurringPayments: new Set(["createdAt", "updatedAt", "deviceId", "isPaused", "pausedDate"]),
  recurringOccurrences: new Set(["createdAt", "updatedAt", "deviceId", "isBounced", "bouncedDate"]),
  investments: new Set([
    "createdAt",
    "updatedAt",
    "deviceId",
    "currentValueMinor",
    "lastValuationDate",
    "upstoxHoldingName",
  ]),
  investmentOccurrences: new Set(["createdAt", "updatedAt", "deviceId"]),
  lendingEntries: new Set(["createdAt", "updatedAt", "deviceId"]),
  splitAllocations: new Set(["createdAt", "updatedAt", "deviceId"]),
  creditCardEMIs: new Set(["createdAt", "updatedAt", "deviceId"]),
  emiInstallments: new Set(["createdAt", "updatedAt", "deviceId"]),
  loans: new Set(["createdAt", "updatedAt", "deviceId"]),
  loanInstallments: new Set(["createdAt", "updatedAt", "deviceId"]),
  cardPayments: new Set(["createdAt", "updatedAt", "deviceId"]),
  // The projection is rebuilt: only its identity/timestamps change.
  events: new Set(["id", "createdAt", "updatedAt", "deviceId"]),
  // A v1 import merges the four lists; `updatedAt` refreshes, nothing else moves.
  settings: new Set(["updatedAt"]),
};

/** Events are matched by their unique source, not by their regenerated id. */
export function eventKey(event: MoneyEvent): string {
  return `${event.sourceType}:${event.sourceId}`;
}

/** Field-by-field comparison of two row sets of the same table. */
export function diffRows<T extends DiffRow>(
  table: string,
  before: readonly T[],
  after: readonly T[],
  options: RowDiffOptions<T>,
): EntityDifference[] {
  const keyOf = options.keyOf ?? ((row: T) => row.id);
  const beforeByKey = new Map(before.map((row) => [keyOf(row), row]));
  const afterByKey = new Map(after.map((row) => [keyOf(row), row]));
  const differences: EntityDifference[] = [];

  for (const [key, row] of beforeByKey) {
    const counterpart = afterByKey.get(key);
    if (!counterpart) {
      differences.push({ table, row: key, field: "(missing)", before: render(row), after: "" });
      continue;
    }
    const fields = new Set([...Object.keys(row), ...Object.keys(counterpart)]);
    for (const field of fields) {
      if (options.ignore.has(field)) continue;
      const left = (row as Record<string, unknown>)[field];
      const right = (counterpart as Record<string, unknown>)[field];
      if (deepEqual(left, right)) continue;
      differences.push({
        table,
        row: key,
        field,
        before: render(left),
        after: render(right),
      });
    }
  }
  for (const [key, row] of afterByKey) {
    if (!beforeByKey.has(key)) {
      differences.push({ table, row: key, field: "(added)", before: "", after: render(row) });
    }
  }
  return differences;
}

/* ------------------------------------------------------------------ */
/* Generic JSON diff (golden iOS round-trip)                           */
/* ------------------------------------------------------------------ */

export type JsonDifference = {
  path: string;
  before: string;
  after: string;
};

/**
 * Recursive JSON diff. Object arrays whose elements carry `id`/`backupID`
 * are matched by that key (order-independent); everything else compares by
 * position. `ignore` holds exact dotted paths (e.g. `"exportedAt"`).
 */
export function diffJson(
  before: unknown,
  after: unknown,
  ignore: readonly string[] = [],
): JsonDifference[] {
  const skipped = new Set(ignore);
  const differences: JsonDifference[] = [];
  walkJson("", before, after, skipped, differences);
  return differences;
}

function walkJson(
  path: string,
  before: unknown,
  after: unknown,
  ignore: ReadonlySet<string>,
  out: JsonDifference[],
): void {
  if (ignore.has(path) || deepEqual(before, after)) return;

  if (isPlainObject(before) && isPlainObject(after)) {
    const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
    for (const key of [...keys].sort()) {
      walkJson(path === "" ? key : `${path}.${key}`, before[key], after[key], ignore, out);
    }
    return;
  }

  if (Array.isArray(before) && Array.isArray(after)) {
    if (identityKeyed(before) && identityKeyed(after)) {
      const beforeById = new Map(before.map((row) => [identityKey(row), row]));
      const afterById = new Map(after.map((row) => [identityKey(row), row]));
      const ids = new Set([...beforeById.keys(), ...afterById.keys()]);
      for (const id of [...ids].sort()) {
        walkJson(`${path}[${id}]`, beforeById.get(id), afterById.get(id), ignore, out);
      }
      return;
    }
    const length = Math.max(before.length, after.length);
    for (let index = 0; index < length; index += 1) {
      walkJson(`${path}[${index}]`, before[index], after[index], ignore, out);
    }
    return;
  }

  out.push({ path: path || "(root)", before: render(before), after: render(after) });
}

/* ------------------------------------------------------------------ */
/* Comparison helpers                                                  */
/* ------------------------------------------------------------------ */

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== typeof b) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((value, index) => deepEqual(value, b[index]));
  }
  if (typeof a === "object" && typeof b === "object") {
    const left = definedEntries(a);
    const right = definedEntries(b);
    if (left.size !== right.size) return false;
    for (const [key, value] of left) {
      if (!right.has(key)) return false;
      if (!deepEqual(value, right.get(key))) return false;
    }
    return true;
  }
  return false;
}

/** Own keys whose value is not `undefined`: absent and unset are equal. */
function definedEntries(value: object): Map<string, unknown> {
  const entries = new Map<string, unknown>();
  for (const [key, entry] of Object.entries(value)) {
    if (entry !== undefined) entries.set(key, entry);
  }
  return entries;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function identityKeyed(rows: readonly unknown[]): boolean {
  return (
    rows.length > 0 &&
    rows.every(
      (row) =>
        isPlainObject(row) &&
        typeof (row.id ?? row.backupID) === "string",
    )
  );
}

function identityKey(row: unknown): string {
  const object = row as Record<string, unknown>;
  return String(object.id ?? object.backupID);
}

function render(value: unknown): string {
  if (value === undefined) return "(unset)";
  return JSON.stringify(value) ?? String(value);
}
