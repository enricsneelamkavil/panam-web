/**
 * Dexie schema v1 — `09` §6.1.
 *
 * Rules:
 *
 * - Entity shapes come from `@/domain/models/entities` (canonical models);
 *   this file only declares tables and indexes.
 * - Money stays integer paise; nothing here computes totals (D-01/D-02).
 * - Every schema change increments `SCHEMA_VERSIONS` and adds an
 *   `.upgrade()` (see `migrations.ts` for the strategy and test harness).
 * - `meta.schemaVersion` mirrors `db.verno` for the backup codec (`09` §6.3).
 *
 * One documented correction to the illustrative `09` §6.1 snippet: the
 * `cardPayments` date index is `date` (the field name on `CardPayment`),
 * not `localDate`, which does not exist on that entity.
 */

import Dexie, { type Table, type Transaction as DexieTransaction } from "dexie";
import { appLockEnrollmentKey } from "./app-lock-enrollment";

import type {
  CardPayment,
  Category,
  CreditCardEMI,
  CreditLimitGroup,
  EMIInstallment,
  Investment,
  InvestmentOccurrence,
  LendingEntry,
  Loan,
  LoanInstallment,
  MoneyEvent,
  Person,
  RecurringOccurrence,
  RecurringPayment,
  SplitAllocation,
  Transaction,
  Account,
} from "@/domain/models/entities";
import type {
  ImportBatch,
  ImportCandidate,
  JobRun,
  MetaRow,
  SecretRecord,
  Settings,
  SyncLogEntry,
} from "@/domain/models/supporting";

import { isCloudDatabase, trackWrites } from "./track-writes";

export const DB_NAME = "panam";

/** Store definition strings exactly as Dexie expects them. */
export const V1_STORES = {
  accounts: "id, type, name, createdAt, deletedAt",
  categories: "id, name, groupName, isPreset",
  transactions:
    "id, localDate, type, accountId, toAccountId, categoryId, paidByPersonId, " +
    "merchantName, refundedTransactionId, [localDate+type], [accountId+localDate], " +
    "[categoryId+localDate], [localDate+accountId]",
  people: "id, name, createdAt",
  lendingEntries:
    "id, personId, localDate, kind, linkedTransactionId, sourceTransactionId, [personId+localDate]",
  splitAllocations: "id, transactionId, personId, lendingEntryId, [transactionId+personId]",
  recurringPayments:
    "id, name, cadence, isActive, isPaused, accountId, categoryId, [isActive+isPaused]",
  recurringOccurrences:
    "id, parentId, dueDate, isPaid, isBounced, [parentId+dueDate], [isPaid+dueDate]",
  investments: "id, instrumentType, name, isRecurring, isActive, isPaused",
  investmentOccurrences:
    "id, parentId, dueDate, isContributed, isBounced, isPaused, " +
    "[parentId+dueDate], [isContributed+dueDate]",
  creditCardEMIs: "id, accountId, isActive, name",
  emiInstallments: "id, parentId, dueDate, isPaid, [parentId+dueDate], [isPaid+dueDate]",
  loans: "id, isActive, name",
  loanInstallments: "id, parentId, dueDate, isPaid, [parentId+dueDate], [isPaid+dueDate]",
  cardPayments: "id, cardId, sourceAccountId, date, type",
  events:
    "id, localDate, type, accountId, categoryId, personId, sourceType, sourceId, *tokens, " +
    "[type+localDate], [localDate+type]",
  settings: "id",
  secrets: "id, kind, refId",
  importBatches: "id, kind, status, createdAt",
  importCandidates: "id, batchId, status, fingerprint, [batchId+status]",
  jobRuns: "id",
  meta: "key",
  syncLog: "id, at, entity, entityId",
} as const;

const V4_STORES = {
  ...V1_STORES,
  accounts: "id, type, name, createdAt, deletedAt, creditLimitGroupId",
  creditLimitGroups: "id, name, createdAt, updatedAt, deviceId, deletedAt, creditLimitMinor",
  investments: "id, instrumentType, name, isRecurring, isActive, isPaused, isin, symbol",
} as const;

export type StoreName = keyof typeof V4_STORES;

/** Every table in declaration order (transaction scopes are built from this). */
export const ALL_STORES: readonly StoreName[] = Object.keys(V4_STORES) as StoreName[];

/** Tables that hold user financial data and are cleared/replaced by restore. */
export const ENTITY_STORES = [
  "accounts",
  "creditLimitGroups",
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
] as const satisfies readonly StoreName[];

/**
 * Derived projection table (D-01). Annotated (not `satisfies`) so the
 * literal union survives array-spread inference in the restore code.
 */
export const EVENT_STORE: StoreName = "events";

export type SchemaUpgrade = (tx: DexieTransaction) => Promise<void> | void;

export type SchemaDefinition = {
  version: number;
  stores: Record<string, string>;
  upgrade?: SchemaUpgrade;
};

/** v1 is the first shipped schema; later versions append here (`09` §6.3). */
export const SCHEMA_VERSIONS: readonly SchemaDefinition[] = [
  { version: 1, stores: V1_STORES },
  {
    version: 2,
    stores: {
      ...V1_STORES,
      investments: "id, instrumentType, name, isRecurring, isActive, isPaused, isin, symbol",
    },
    // Additive only: existing `investments` rows keep every field; `isin` and
    // `symbol` are new optional columns, undefined for legacy rows. No data
    // transformation, no fabrication, no financial effect.
    upgrade: async () => {
      // Intentionally no-op: Dexie adds the newly declared columns automatically.
    },
  },
  {
    version: 3,
    stores: {
      ...V1_STORES,
      investments: "id, instrumentType, name, isRecurring, isActive, isPaused, isin, symbol",
    },
    // M6: optional `distributions` evidence array on each holding. Existing rows
    // remain undefined; no history inferred and no financial effect.
    upgrade: async () => {
      // Intentionally no-op: Dexie adds the newly declared column automatically.
    },
  },
  {
    version: 4,
    stores: V4_STORES,
    // CC2-A: additive `creditLimitGroups` store for shared credit-limit groups.
    // Existing rows are unaffected; the new store is empty until groups are created.
    // No data transformation, no fabrication, no financial effect.
    upgrade: async () => {
      // Intentionally no-op: Dexie adds the newly declared store automatically.
    },
  },
];

/** Applies schema definitions to a Dexie instance in ascending version order. */
export function applySchema(
  db: Dexie,
  versions: readonly SchemaDefinition[] = SCHEMA_VERSIONS,
): void {
  const ordered = [...versions].sort((a, b) => a.version - b.version);
  if (ordered.length === 0) throw new Error("schema requires at least one version");
  for (const definition of ordered) {
    const version = db.version(definition.version).stores(definition.stores);
    if (definition.upgrade) version.upgrade(definition.upgrade);
  }
}

export class PanamDatabase extends Dexie {
  readonly accounts!: Table<Account, string>;
  readonly creditLimitGroups!: Table<CreditLimitGroup, string>;
  readonly categories!: Table<Category, string>;
  readonly transactions!: Table<Transaction, string>;
  readonly people!: Table<Person, string>;
  readonly lendingEntries!: Table<LendingEntry, string>;
  readonly splitAllocations!: Table<SplitAllocation, string>;
  readonly recurringPayments!: Table<RecurringPayment, string>;
  readonly recurringOccurrences!: Table<RecurringOccurrence, string>;
  readonly investments!: Table<Investment, string>;
  readonly investmentOccurrences!: Table<InvestmentOccurrence, string>;
  readonly creditCardEMIs!: Table<CreditCardEMI, string>;
  readonly emiInstallments!: Table<EMIInstallment, string>;
  readonly loans!: Table<Loan, string>;
  readonly loanInstallments!: Table<LoanInstallment, string>;
  readonly cardPayments!: Table<CardPayment, string>;
  readonly events!: Table<MoneyEvent, string>;
  readonly settings!: Table<Settings, string>;
  readonly secrets!: Table<SecretRecord, string>;
  readonly importBatches!: Table<ImportBatch, string>;
  readonly importCandidates!: Table<ImportCandidate, string>;
  readonly jobRuns!: Table<JobRun, string>;
  readonly meta!: Table<MetaRow, string>;
  readonly syncLog!: Table<SyncLogEntry, string>;

  constructor(name: string = DB_NAME, versions: readonly SchemaDefinition[] = SCHEMA_VERSIONS) {
    super(name);
    applySchema(this, versions);
    // Only a database created by this build has known unenrolled provenance.
    this.on("populate", (tx) =>
      tx.table("meta").add({
        key: appLockEnrollmentKey,
        value: { status: "unenrolled", ownerId: null },
      }),
    );
    if (isCloudDatabase(this)) trackWrites(this);
  }
}
