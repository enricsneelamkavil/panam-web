/**
 * v1 backup codec — `09` §14.1, `10` Phase 2, D-07.
 *
 * Parses the iOS `BackupPayload` (`Panam/Models/DriveBackupManager.swift`)
 * into web entities. Validation is **permissive on shape, strict on values**:
 *
 * - `z.looseObject` keeps unknown keys so they are *reported* rather than
 *   silently dropped (real backups may carry fields from other app versions);
 * - known fields must type-check; a failure returns a field-level `AppError`
 *   and the database is never touched;
 * - money converts rupees → paise with `Math.round(x * 100)` (`09` §14.1);
 * - `backupID` → `id`; ISO-8601 instants → epoch ms, and `LocalDate` fields
 *   resolve in Asia/Kolkata (the domain's fixed zone, `09` §5.1);
 * - dangling references degrade to unset and are listed in the report
 *   (verified iOS behaviour: `safeBackupID` "degrades to nil");
 * - duplicate `backupID`s inside an array are rejected — `put` would
 *   otherwise overwrite a row and silently lose it;
 * - every synthesised value is counted into `report.defaulted` so the import
 *   summary can list exactly what the source did not carry (`09` §14.1).
 *
 * Nothing here touches the database; `restore.ts` commits the plan in one
 * transaction.
 */

import { z } from "zod";

import { toLocalDate } from "@/domain/dates";
import type {
  Account,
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
  Person,
  RecurringOccurrence,
  RecurringPayment,
  SplitAllocation,
  Transaction,
} from "@/domain/models/entities";
import type { V1SettingsLists } from "@/domain/models/supporting";
import { err, ok, type AppError, type Result } from "@/lib/result";

import { findDuplicateKeys } from "../repositories/integrity";

import {
  V1_ACCOUNT_TYPE,
  V1_CADENCE,
  V1_CARD_NETWORK,
  V1_CARD_PAYMENT_TYPE,
  V1_INSTRUMENT_TYPE,
  V1_LENDING_KIND,
  V1_PAYMENT_METHOD,
  V1_TRANSACTION_TYPE,
} from "./v1-enums";

/* ------------------------------------------------------------------ */
/* Schemas (iOS mirror field names, permissive extras, nullish opts)   */
/* ------------------------------------------------------------------ */

/** Opaque ids: `newId()` emits UUIDv4, imports accept any non-empty string. */
const id = z.string().min(1);
const iso = z.string().min(1);
const num = z.number();
const flag = z.boolean();
const optId = id.nullish();
const optNum = num.nullish();
const optIso = iso.nullish();
const optStr = z.string().nullish();
const optFlag = flag.nullish();

const imageSchema = z
  .string()
  .max(400000)
  .regex(/^data:image\/(?:webp|png);base64,[A-Za-z0-9+/]+=*$/);
const accountSchema = z.looseObject({
  backupID: id,
  name: z.string(),
  type: z.enum(["bank", "cash", "wallet", "creditCard"]),
  balance: num,
  creditLimit: optNum,
  statementDay: optNum,
  dueDay: optNum,
  network: z.enum(["Visa", "Mastercard", "RuPay", "Amex", "Diners Club"]).nullish(),
  annualFeeAmount: optNum,
  feeWaiverSpendTarget: optNum,
  feeYearStartDate: optIso,
  createdAt: iso,
  logoImage: imageSchema.optional(),
  cardArtwork: imageSchema.optional(),
  lastFourDigits: optStr,
  statementFetchDay: optNum,
});

const categorySchema = z.looseObject({
  backupID: id,
  name: z.string(),
  icon: z.string(),
  isPreset: flag,
  groupName: optStr,
  colorIndex: optNum,
});

const transactionSchema = z.looseObject({
  backupID: id,
  amount: num,
  date: iso,
  note: z.string(),
  type: z.enum([
    "income",
    "expense",
    "Self Transfer",
    "refund",
    "Cash Withdrawal",
    "interest",
    "dividend",
    "Tax and Fee",
    "adjustment",
  ]),
  merchantName: optStr,
  accountID: optId,
  toAccountID: optId,
  categoryID: optId,
  paymentMethod: z.enum(["Cash", "UPI", "Card", "Net Banking", "Wallet", "Other"]).nullish(),
  upiApp: optStr,
  isSplit: flag,
  myPortionAmount: optNum,
  isLendingRepayment: flag,
  isCardPaymentSettlement: flag,
  // Supported when a non-iOS writer supplies them (`09` §5.4).
  paidByPersonID: optId,
  refundedTransactionID: optId,
  paymentMethodsRaw: optStr,
  additionalPaymentMethodDetailsRaw: optStr,
});

const personSchema = z.looseObject({
  backupID: id,
  name: z.string(),
  createdAt: iso,
});

const recurringPaymentSchema = z.looseObject({
  backupID: id,
  name: z.string(),
  expectedAmount: num,
  cadence: z.enum(["daily", "monthly", "quarterly", "halfYearly", "yearly"]),
  startDate: iso,
  categoryID: optId,
  accountID: optId,
  isSubscription: flag,
  isNecessary: optFlag,
  isActive: flag,
  autopayEnabled: flag,
  isIncome: flag,
  cancelledDate: optIso,
  personID: optId,
  isPaused: optFlag,
  pausedDate: optIso,
});

const recurringOccurrenceSchema = z.looseObject({
  backupID: id,
  dueDate: iso,
  expectedAmount: num,
  actualAmount: optNum,
  isPaid: flag,
  paidDate: optIso,
  linkedTransactionID: optId,
  parentID: optId,
  isBounced: optFlag,
  bouncedDate: optIso,
});

const investmentSchema = z.looseObject({
  backupID: id,
  instrumentType: z.enum([
    "mutualFund",
    "stock",
    "epf",
    "gold",
    "silver",
    "chitFund",
    "recurringDeposit",
    "platinum",
    "other",
  ]),
  name: z.string(),
  amount: num,
  date: iso,
  note: z.string(),
  accountID: optId,
  linkedTransactionID: optId,
  isRecurring: flag,
  isActive: flag,
  cadence: z.enum(["daily", "monthly", "quarterly", "halfYearly", "yearly"]).nullish(),
  autopayEnabled: flag,
  priorAmount: num,
  isPaused: optFlag,
  pausedDate: optIso,
  currentValue: optNum,
  lastValuationDate: optIso,
  upstoxHoldingName: optStr,
});

const investmentOccurrenceSchema = z.looseObject({
  backupID: id,
  dueDate: iso,
  expectedAmount: num,
  actualAmount: optNum,
  isContributed: flag,
  contributedDate: optIso,
  linkedTransactionID: optId,
  parentID: optId,
  isBounced: optFlag,
  bouncedDate: optIso,
  isPaused: optFlag,
  pausedDate: optIso,
});

const lendingEntrySchema = z.looseObject({
  backupID: id,
  amount: num,
  date: iso,
  note: z.string(),
  kind: z.enum(["lent", "repaymentReceived", "borrowed", "repaymentMade"]),
  personID: optId,
  linkedTransactionID: optId,
  sourceTransactionID: optId,
});

const splitAllocationSchema = z.looseObject({
  backupID: id,
  amount: num,
  personID: optId,
  transactionID: optId,
  lendingEntryID: optId,
});

const creditCardEmiSchema = z.looseObject({
  backupID: id,
  name: z.string(),
  accountID: optId,
  principalAmount: num,
  monthlyAmount: num,
  tenureMonths: num,
  startDate: iso,
  isActive: flag,
});

const emiInstallmentSchema = z.looseObject({
  backupID: id,
  installmentNumber: num,
  dueDate: iso,
  amount: num,
  isPaid: flag,
  paidDate: optIso,
  linkedTransactionID: optId,
  parentID: optId,
});

const cardPaymentSchema = z.looseObject({
  backupID: id,
  type: z.enum(["Bill Payment", "Cash Advance"]),
  amount: num,
  feeAmount: optNum,
  extraUnloggedAmount: num,
  extraAmountCategoryID: optId,
  date: iso,
  note: z.string(),
  cardID: optId,
  sourceAccountID: optId,
  cardTransactionID: optId,
  sourceTransactionID: optId,
  feeTransactionID: optId,
});

const loanSchema = z.looseObject({
  backupID: id,
  name: z.string(),
  principalAmount: num,
  interestRate: optNum,
  emiAmount: num,
  tenureMonths: num,
  startDate: iso,
  accountID: optId,
  isActive: flag,
});

const loanInstallmentSchema = z.looseObject({
  backupID: id,
  installmentNumber: num,
  dueDate: iso,
  amount: num,
  isPaid: flag,
  paidDate: optIso,
  linkedTransactionID: optId,
  parentID: optId,
});

const settingsListsSchema = z.looseObject({
  gmailSenderTerms: z.string(),
  statementSenderTerms: z.string(),
  dematSenderTerms: z.string(),
  upiLogos: z.record(z.string(), imageSchema).optional(),
  knownUPIApps: z.string(),
});

const ARRAY_SCHEMAS = {
  accounts: accountSchema,
  categories: categorySchema,
  transactions: transactionSchema,
  people: personSchema,
  recurringPayments: recurringPaymentSchema,
  recurringOccurrences: recurringOccurrenceSchema,
  investments: investmentSchema,
  investmentOccurrences: investmentOccurrenceSchema,
  lendingEntries: lendingEntrySchema,
  creditCardEMIs: creditCardEmiSchema,
  emiInstallments: emiInstallmentSchema,
  cardPayments: cardPaymentSchema,
  splitAllocations: splitAllocationSchema,
  loans: loanSchema,
  loanInstallments: loanInstallmentSchema,
} as const;

type ArrayKey = keyof typeof ARRAY_SCHEMAS;

const ARRAY_KEYS = Object.keys(ARRAY_SCHEMAS) as ArrayKey[];

/* ------------------------------------------------------------------ */
/* Report types                                                        */
/* ------------------------------------------------------------------ */

export type FieldDefault = {
  table: string;
  field: string;
  /** Rows affected. */
  count: number;
};

export type DanglingReference = {
  table: string;
  rowId: string;
  field: string;
  targetId: string;
};

export type V1ParseReport = {
  /** Web fields synthesised from the documented default map (`09` §14.1). */
  defaulted: FieldDefault[];
  /** Source keys this build does not know: not imported, listed here. */
  unsupportedKeys: string[];
  /** Source references pointing at a missing row → imported as unset. */
  dangling: DanglingReference[];
};

export type ParsedV1Backup = {
  entities: {
    accounts: Account[];
    creditLimitGroups: CreditLimitGroup[];
    categories: Category[];
    people: Person[];
    recurringPayments: RecurringPayment[];
    recurringOccurrences: RecurringOccurrence[];
    investments: Investment[];
    investmentOccurrences: InvestmentOccurrence[];
    creditCardEMIs: CreditCardEMI[];
    emiInstallments: EMIInstallment[];
    loans: Loan[];
    loanInstallments: LoanInstallment[];
    transactions: Transaction[];
    lendingEntries: LendingEntry[];
    splitAllocations: SplitAllocation[];
    cardPayments: CardPayment[];
  };
  settingsLists: V1SettingsLists | null;
  report: V1ParseReport;
};

export type V1Issue = { path: string; message: string; unsupported?: boolean };

type Row = Record<string, unknown>;

function invalidBackup(issues: readonly V1Issue[]): AppError {
  const first = issues[0];
  return {
    kind: "import",
    code: "import.invalid-backup",
    message:
      issues.length === 1
        ? `Backup file is not valid at ${first?.path ?? "top level"}.`
        : `Backup file is not valid at ${issues.length} fields, starting with ${first?.path ?? "top level"}.`,
    ...(first?.path === undefined ? {} : { field: first.path }),
  };
}

/** Per-array collector: issues, defaulted-field counts, unsupported keys. */
class ArrayCtx {
  readonly issues: V1Issue[] = [];
  private readonly defaults = new Map<string, FieldDefault>();

  constructor(readonly table: ArrayKey) {}

  fail(index: number, field: string, message: string): void {
    this.issues.push({ path: `${this.table}[${index}].${field}`, message });
  }

  /** Counts a field the source lacked and the default map synthesises. */
  dflt(index: number, field: string): void {
    void index;
    const key = `${this.table}.${field}`;
    const entry = this.defaults.get(key);
    if (entry) entry.count += 1;
    else this.defaults.set(key, { table: this.table, field, count: 1 });
  }

  defaultEntries(): FieldDefault[] {
    return [...this.defaults.values()];
  }

  get failed(): boolean {
    return this.issues.some((issue) => !issue.unsupported);
  }
}

/* ------------------------------------------------------------------ */
/* Value readers                                                       */
/* ------------------------------------------------------------------ */

function paise(rupees: number): number {
  return Math.round(rupees * 100);
}

/** Bare ISO-8601 parse without a table context (payload-level metadata). */
function parseInstant(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function readInstant(ctx: ArrayCtx, index: number, field: string, row: Row): number | null {
  const raw = row[field];
  if (raw === undefined || raw === null) return null;
  const ms = Date.parse(String(raw));
  if (!Number.isFinite(ms)) {
    ctx.fail(index, field, "Expected an ISO-8601 date-time.");
    return null;
  }
  return ms;
}

function readLocalDate(ctx: ArrayCtx, index: number, field: string, row: Row): string | null {
  const raw = row[field];
  if (raw === undefined || raw === null) return null;
  const ms = Date.parse(String(raw));
  if (!Number.isFinite(ms)) {
    ctx.fail(index, field, "Expected an ISO-8601 date-time.");
    return null;
  }
  return toLocalDate(ms);
}

function readOptionalLocalDate(
  ctx: ArrayCtx,
  index: number,
  field: string,
  row: Row,
): string | undefined {
  const raw = row[field];
  if (raw === undefined || raw === null) return undefined;
  return readLocalDate(ctx, index, field, row) ?? undefined;
}

function readMoney(ctx: ArrayCtx, index: number, field: string, row: Row): number | null {
  const raw = row[field];
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    ctx.fail(index, field, "Expected a finite amount.");
    return null;
  }
  return paise(raw);
}

function readOptionalMoney(
  ctx: ArrayCtx,
  index: number,
  field: string,
  row: Row,
): number | undefined {
  const raw = row[field];
  if (raw === undefined || raw === null) return undefined;
  return readMoney(ctx, index, field, row) ?? undefined;
}

/** Plain finite number (day-of-month, count) — no rupee conversion. */
function readOptionalNumber(
  ctx: ArrayCtx,
  index: number,
  field: string,
  row: Row,
): number | undefined {
  const raw = row[field];
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    ctx.fail(index, field, "Expected a number.");
    return undefined;
  }
  return raw;
}

function readEnum<T extends string>(
  ctx: ArrayCtx,
  index: number,
  field: string,
  row: Row,
  lookup: Record<string, T>,
): T | null {
  const raw = row[field];
  if (raw === undefined || raw === null) return null;
  const mapped = lookup[String(raw)];
  if (mapped === undefined) {
    ctx.fail(index, field, "Unsupported value for this field.");
    return null;
  }
  return mapped;
}

function readOptionalEnum<T extends string>(
  ctx: ArrayCtx,
  index: number,
  field: string,
  row: Row,
  lookup: Record<string, T>,
): T | undefined {
  const raw = row[field];
  if (raw === undefined || raw === null) return undefined;
  return readEnum(ctx, index, field, row, lookup) ?? undefined;
}

function readId(row: Row, field: string): string | undefined {
  const raw = row[field];
  return typeof raw === "string" && raw.length > 0 ? raw : undefined;
}

/**
 * Spread helper for optional ids. The ternary form
 * `...(readId(...) === undefined ? {} : { k: readId(...) })` cannot narrow
 * across two calls under `exactOptionalPropertyTypes`, so the value is read
 * once here and the key is applied conditionally.
 */
function idEntry<K extends string>(value: string | undefined, key: K): { [P in K]?: string } {
  return (value === undefined ? {} : { [key]: value }) as { [P in K]?: string };
}

function present(row: Row, field: string): boolean {
  return row[field] !== undefined && row[field] !== null;
}

/* ------------------------------------------------------------------ */
/* Converters                                                          */
/* ------------------------------------------------------------------ */

/** Timestamps for rows whose iOS mirror carries no `createdAt`. */
type FallbackTime = { createdAt: number; updatedAt: number };

function convertAccounts(rows: Row[], ctx: ArrayCtx): Account[] {
  const out: Account[] = [];
  rows.forEach((row, index) => {
    const createdAt = readInstant(ctx, index, "createdAt", row);
    const balance = readMoney(ctx, index, "balance", row);
    if (createdAt === null || balance === null) return;
    const type = readEnum(ctx, index, "type", row, V1_ACCOUNT_TYPE);
    if (type === null) return;
    const network = readOptionalEnum(ctx, index, "network", row, V1_CARD_NETWORK);
    const creditLimit = readOptionalMoney(ctx, index, "creditLimit", row);
    const annualFee = readOptionalMoney(ctx, index, "annualFeeAmount", row);
    const feeTarget = readOptionalMoney(ctx, index, "feeWaiverSpendTarget", row);
    const feeYearStartDate = readOptionalLocalDate(ctx, index, "feeYearStartDate", row);
    const statementDay = readOptionalNumber(ctx, index, "statementDay", row);
    const dueDay = readOptionalNumber(ctx, index, "dueDay", row);
    const statementFetchDay = readOptionalNumber(ctx, index, "statementFetchDay", row);

    if (!present(row, "statementFetchDay")) ctx.dflt(index, "statementFetchDay");
    ctx.dflt(index, "updatedAt");
    ctx.dflt(index, "deviceId");

    out.push({
      id: String(row.backupID),
      name: String(row.name),
      type,
      balanceMinor: balance,
      ...(creditLimit === undefined ? {} : { creditLimitMinor: creditLimit }),
      ...(statementDay === undefined ? {} : { statementDay }),
      ...(dueDay === undefined ? {} : { dueDay }),
      ...(network === undefined ? {} : { network }),
      ...(annualFee === undefined ? {} : { annualFeeMinor: annualFee }),
      ...(feeTarget === undefined ? {} : { feeWaiverSpendTargetMinor: feeTarget }),
      ...(feeYearStartDate === undefined ? {} : { feeYearStartDate }),
      ...(typeof row.logoImage === "string" ? { logoImage: row.logoImage } : {}),
      ...(typeof row.cardArtwork === "string" ? { cardArtwork: row.cardArtwork } : {}),
      ...(typeof row.lastFourDigits === "string" ? { lastFourDigits: row.lastFourDigits } : {}),
      ...(statementFetchDay === undefined ? {} : { statementFetchDay }),
      createdAt,
      updatedAt: createdAt,
      deviceId: "import",
    });
  });
  return out;
}

function convertCategories(rows: Row[], ctx: ArrayCtx, fallback: FallbackTime): Category[] {
  const out: Category[] = [];
  rows.forEach((row, index) => {
    const sourceIndex = row.colorIndex;
    if (typeof sourceIndex !== "number") ctx.dflt(index, "colorIndex");
    ctx.dflt(index, "updatedAt");
    ctx.dflt(index, "deviceId");
    out.push({
      id: String(row.backupID),
      name: String(row.name),
      icon: String(row.icon),
      isPreset: Boolean(row.isPreset),
      ...(typeof row.groupName === "string" ? { groupName: row.groupName } : {}),
      // -1 until the deterministic assignment below (`09` §14.1).
      colorIndex: typeof sourceIndex === "number" ? sourceIndex : -1,
      createdAt: fallback.createdAt,
      updatedAt: fallback.updatedAt,
      deviceId: "import",
    });
  });
  return out;
}

function convertPeople(rows: Row[], ctx: ArrayCtx): Person[] {
  const out: Person[] = [];
  rows.forEach((row, index) => {
    const createdAt = readInstant(ctx, index, "createdAt", row);
    if (createdAt === null) return;
    ctx.dflt(index, "updatedAt");
    ctx.dflt(index, "deviceId");
    out.push({
      id: String(row.backupID),
      name: String(row.name),
      createdAt,
      updatedAt: createdAt,
      deviceId: "import",
    });
  });
  return out;
}

function convertTransactions(rows: Row[], ctx: ArrayCtx, fallback: FallbackTime): Transaction[] {
  const out: Transaction[] = [];
  rows.forEach((row, index) => {
    const occurredAt = readInstant(ctx, index, "date", row);
    const amount = readMoney(ctx, index, "amount", row);
    if (occurredAt === null || amount === null) return;
    const type = readEnum(ctx, index, "type", row, V1_TRANSACTION_TYPE);
    if (type === null) return;
    const paymentMethod = readOptionalEnum(ctx, index, "paymentMethod", row, V1_PAYMENT_METHOD);
    if (present(row, "paymentMethod") && paymentMethod === undefined) return;
    const myPortion = readOptionalMoney(ctx, index, "myPortionAmount", row);

    // Documented default (`09` §14.1): derive the raw list from the method.
    let paymentMethodsRaw: string | undefined;
    if (typeof row.paymentMethodsRaw === "string") {
      paymentMethodsRaw = row.paymentMethodsRaw;
    } else {
      ctx.dflt(index, "paymentMethodsRaw");
      paymentMethodsRaw = paymentMethod;
    }

    // v1 never carried the typed list (`03` §6); it resets to empty unless a
    // writer supplied the iOS JSON blob.
    let additionalPaymentMethods: Transaction["additionalPaymentMethods"] = [];
    if (typeof row.additionalPaymentMethodDetailsRaw === "string") {
      additionalPaymentMethods = parseAdditionalMethods(
        row.additionalPaymentMethodDetailsRaw,
        ctx,
        index,
      );
    } else {
      ctx.dflt(index, "additionalPaymentMethods");
    }

    ctx.dflt(index, "updatedAt");
    ctx.dflt(index, "deviceId");

    out.push({
      id: String(row.backupID),
      amountMinor: amount,
      occurredAt,
      localDate: toLocalDate(occurredAt),
      note: String(row.note),
      type,
      ...(typeof row.merchantName === "string" ? { merchantName: row.merchantName } : {}),
      ...idEntry(readId(row, "accountID"), "accountId"),
      ...idEntry(readId(row, "toAccountID"), "toAccountId"),
      ...idEntry(readId(row, "categoryID"), "categoryId"),
      ...(paymentMethod === undefined ? {} : { paymentMethod }),
      ...(paymentMethodsRaw === undefined ? {} : { paymentMethodsRaw }),
      ...(additionalPaymentMethods === undefined ? {} : { additionalPaymentMethods }),
      ...(typeof row.upiApp === "string" ? { upiApp: row.upiApp } : {}),
      ...idEntry(readId(row, "paidByPersonID"), "paidByPersonId"),
      isSplit: Boolean(row.isSplit),
      ...(myPortion === undefined ? {} : { myPortionMinor: myPortion }),
      isLendingRepayment: Boolean(row.isLendingRepayment),
      isCardPaymentSettlement: Boolean(row.isCardPaymentSettlement),
      ...idEntry(readId(row, "refundedTransactionID"), "refundedTransactionId"),
      createdAt: fallback.createdAt,
      updatedAt: fallback.updatedAt,
      deviceId: "import",
    });
  });
  return out;
}

/**
 * The iOS JSON blob (`additionalPaymentMethodDetailsRaw`) → typed rows.
 * `method` carries the iOS raw value; `accountBackupID` is a flat id.
 */
function parseAdditionalMethods(
  raw: string,
  ctx: ArrayCtx,
  index: number,
): NonNullable<Transaction["additionalPaymentMethods"]> {
  if (raw.trim().length === 0) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    ctx.fail(index, "additionalPaymentMethodDetailsRaw", "Expected a JSON array.");
    return [];
  }
  if (!Array.isArray(parsed)) {
    ctx.fail(index, "additionalPaymentMethodDetailsRaw", "Expected a JSON array.");
    return [];
  }
  const out: NonNullable<Transaction["additionalPaymentMethods"]> = [];
  parsed.forEach((entry, position) => {
    if (typeof entry !== "object" || entry === null) {
      ctx.fail(index, `additionalPaymentMethodDetailsRaw[${position}]`, "Expected an object.");
      return;
    }
    const item = entry as Row;
    const method = readEnum(
      ctx,
      index,
      `additionalPaymentMethodDetailsRaw[${position}].method`,
      item,
      V1_PAYMENT_METHOD,
    );
    if (method === null) return;
    const amount =
      typeof item.amount === "number" && Number.isFinite(item.amount)
        ? paise(item.amount)
        : undefined;
    out.push({
      method,
      detail: typeof item.detail === "string" ? item.detail : "",
      ...(amount === undefined ? {} : { amountMinor: amount }),
      upiApp: typeof item.upiApp === "string" ? item.upiApp : "",
      ...(typeof item.accountBackupID === "string" ? { accountId: item.accountBackupID } : {}),
    });
  });
  return out;
}

function convertRecurringPayments(
  rows: Row[],
  ctx: ArrayCtx,
  fallback: FallbackTime,
): RecurringPayment[] {
  const out: RecurringPayment[] = [];
  rows.forEach((row, index) => {
    const startDate = readLocalDate(ctx, index, "startDate", row);
    const expected = readMoney(ctx, index, "expectedAmount", row);
    if (startDate === null || expected === null) return;
    const cadence = readEnum(ctx, index, "cadence", row, V1_CADENCE);
    if (cadence === null) return;
    const cancelledDate = readOptionalLocalDate(ctx, index, "cancelledDate", row);
    const pausedDate = readOptionalLocalDate(ctx, index, "pausedDate", row);

    if (!present(row, "isPaused")) ctx.dflt(index, "isPaused");
    ctx.dflt(index, "updatedAt");
    ctx.dflt(index, "deviceId");

    out.push({
      id: String(row.backupID),
      name: String(row.name),
      expectedAmountMinor: expected,
      cadence,
      startDate,
      ...idEntry(readId(row, "categoryID"), "categoryId"),
      ...idEntry(readId(row, "accountID"), "accountId"),
      isSubscription: Boolean(row.isSubscription),
      ...(row.isNecessary === null || row.isNecessary === undefined
        ? {}
        : { isNecessary: Boolean(row.isNecessary) }),
      isActive: Boolean(row.isActive),
      autopayEnabled: Boolean(row.autopayEnabled),
      isIncome: Boolean(row.isIncome),
      ...(cancelledDate === undefined ? {} : { cancelledDate }),
      isPaused: Boolean(row.isPaused),
      ...(pausedDate === undefined ? {} : { pausedDate }),
      ...idEntry(readId(row, "personID"), "personId"),
      createdAt: fallback.createdAt,
      updatedAt: fallback.updatedAt,
      deviceId: "import",
    });
  });
  return out;
}

function convertRecurringOccurrences(
  rows: Row[],
  ctx: ArrayCtx,
  fallback: FallbackTime,
): RecurringOccurrence[] {
  const out: RecurringOccurrence[] = [];
  rows.forEach((row, index) => {
    const dueDate = readLocalDate(ctx, index, "dueDate", row);
    const expected = readMoney(ctx, index, "expectedAmount", row);
    if (dueDate === null || expected === null) return;
    const actual = readOptionalMoney(ctx, index, "actualAmount", row);
    const paidDate = readOptionalLocalDate(ctx, index, "paidDate", row);
    const bouncedDate = readOptionalLocalDate(ctx, index, "bouncedDate", row);

    if (!present(row, "isBounced")) ctx.dflt(index, "isBounced");
    ctx.dflt(index, "updatedAt");
    ctx.dflt(index, "deviceId");

    out.push({
      id: String(row.backupID),
      ...idEntry(readId(row, "parentID"), "parentId"),
      dueDate,
      expectedAmountMinor: expected,
      ...(actual === undefined ? {} : { actualAmountMinor: actual }),
      isPaid: Boolean(row.isPaid),
      ...(paidDate === undefined ? {} : { paidDate }),
      isBounced: Boolean(row.isBounced),
      ...(bouncedDate === undefined ? {} : { bouncedDate }),
      ...idEntry(readId(row, "linkedTransactionID"), "linkedTransactionId"),
      createdAt: fallback.createdAt,
      updatedAt: fallback.updatedAt,
      deviceId: "import",
    });
  });
  return out;
}

function convertInvestments(rows: Row[], ctx: ArrayCtx, fallback: FallbackTime): Investment[] {
  const out: Investment[] = [];
  rows.forEach((row, index) => {
    const date = readLocalDate(ctx, index, "date", row);
    const amount = readMoney(ctx, index, "amount", row);
    const prior = readMoney(ctx, index, "priorAmount", row);
    if (date === null || amount === null || prior === null) return;
    const instrumentType = readEnum(ctx, index, "instrumentType", row, V1_INSTRUMENT_TYPE);
    if (instrumentType === null) return;
    const cadence = readOptionalEnum(ctx, index, "cadence", row, V1_CADENCE);
    if (present(row, "cadence") && cadence === undefined) return;
    const currentValue = readOptionalMoney(ctx, index, "currentValue", row);
    const pausedDate = readOptionalLocalDate(ctx, index, "pausedDate", row);
    const lastValuationDate = readOptionalLocalDate(ctx, index, "lastValuationDate", row);

    // Documented defaults (`09` §14.1): no return shown until tracked.
    if (!present(row, "currentValue")) ctx.dflt(index, "currentValue");
    if (!present(row, "lastValuationDate")) ctx.dflt(index, "lastValuationDate");
    if (!present(row, "upstoxHoldingName")) ctx.dflt(index, "upstoxHoldingName");
    if (!present(row, "isPaused")) ctx.dflt(index, "isPaused");
    ctx.dflt(index, "updatedAt");
    ctx.dflt(index, "deviceId");

    out.push({
      id: String(row.backupID),
      instrumentType,
      name: String(row.name),
      amountMinor: amount,
      date,
      note: String(row.note),
      ...idEntry(readId(row, "accountID"), "accountId"),
      ...idEntry(readId(row, "linkedTransactionID"), "linkedTransactionId"),
      isRecurring: Boolean(row.isRecurring),
      isActive: Boolean(row.isActive),
      isPaused: Boolean(row.isPaused),
      ...(pausedDate === undefined ? {} : { pausedDate }),
      ...(cadence === undefined ? {} : { cadence }),
      autopayEnabled: Boolean(row.autopayEnabled),
      priorAmountMinor: prior,
      ...(currentValue === undefined ? {} : { currentValueMinor: currentValue }),
      ...(lastValuationDate === undefined ? {} : { lastValuationDate }),
      ...(typeof row.upstoxHoldingName === "string"
        ? { upstoxHoldingName: row.upstoxHoldingName }
        : {}),
      createdAt: fallback.createdAt,
      updatedAt: fallback.updatedAt,
      deviceId: "import",
    });
  });
  return out;
}

function convertInvestmentOccurrences(
  rows: Row[],
  ctx: ArrayCtx,
  fallback: FallbackTime,
): InvestmentOccurrence[] {
  const out: InvestmentOccurrence[] = [];
  rows.forEach((row, index) => {
    const dueDate = readLocalDate(ctx, index, "dueDate", row);
    const expected = readMoney(ctx, index, "expectedAmount", row);
    if (dueDate === null || expected === null) return;
    const actual = readOptionalMoney(ctx, index, "actualAmount", row);
    const contributedDate = readOptionalLocalDate(ctx, index, "contributedDate", row);
    const bouncedDate = readOptionalLocalDate(ctx, index, "bouncedDate", row);
    const pausedDate = readOptionalLocalDate(ctx, index, "pausedDate", row);

    if (!present(row, "isBounced")) ctx.dflt(index, "isBounced");
    if (!present(row, "isPaused")) ctx.dflt(index, "isPaused");
    ctx.dflt(index, "updatedAt");
    ctx.dflt(index, "deviceId");

    out.push({
      id: String(row.backupID),
      ...idEntry(readId(row, "parentID"), "parentId"),
      dueDate,
      expectedAmountMinor: expected,
      ...(actual === undefined ? {} : { actualAmountMinor: actual }),
      isContributed: Boolean(row.isContributed),
      ...(contributedDate === undefined ? {} : { contributedDate }),
      isBounced: Boolean(row.isBounced),
      ...(bouncedDate === undefined ? {} : { bouncedDate }),
      isPaused: Boolean(row.isPaused),
      ...(pausedDate === undefined ? {} : { pausedDate }),
      ...idEntry(readId(row, "linkedTransactionID"), "linkedTransactionId"),
      createdAt: fallback.createdAt,
      updatedAt: fallback.updatedAt,
      deviceId: "import",
    });
  });
  return out;
}

function convertLendingEntries(rows: Row[], ctx: ArrayCtx, fallback: FallbackTime): LendingEntry[] {
  const out: LendingEntry[] = [];
  rows.forEach((row, index) => {
    const occurredAt = readInstant(ctx, index, "date", row);
    const amount = readMoney(ctx, index, "amount", row);
    if (occurredAt === null || amount === null) return;
    const kind = readEnum(ctx, index, "kind", row, V1_LENDING_KIND);
    if (kind === null) return;
    ctx.dflt(index, "updatedAt");
    ctx.dflt(index, "deviceId");
    out.push({
      id: String(row.backupID),
      amountMinor: amount,
      occurredAt,
      localDate: toLocalDate(occurredAt),
      note: String(row.note),
      kind,
      ...idEntry(readId(row, "personID"), "personId"),
      ...idEntry(readId(row, "linkedTransactionID"), "linkedTransactionId"),
      ...idEntry(readId(row, "sourceTransactionID"), "sourceTransactionId"),
      createdAt: fallback.createdAt,
      updatedAt: fallback.updatedAt,
      deviceId: "import",
    });
  });
  return out;
}

function convertSplitAllocations(
  rows: Row[],
  ctx: ArrayCtx,
  fallback: FallbackTime,
): SplitAllocation[] {
  const out: SplitAllocation[] = [];
  rows.forEach((row, index) => {
    const amount = readMoney(ctx, index, "amount", row);
    if (amount === null) return;
    ctx.dflt(index, "updatedAt");
    ctx.dflt(index, "deviceId");
    out.push({
      id: String(row.backupID),
      amountMinor: amount,
      ...idEntry(readId(row, "personID"), "personId"),
      ...idEntry(readId(row, "transactionID"), "transactionId"),
      ...idEntry(readId(row, "lendingEntryID"), "lendingEntryId"),
      createdAt: fallback.createdAt,
      updatedAt: fallback.updatedAt,
      deviceId: "import",
    });
  });
  return out;
}

function convertCreditCardEmis(
  rows: Row[],
  ctx: ArrayCtx,
  fallback: FallbackTime,
): CreditCardEMI[] {
  const out: CreditCardEMI[] = [];
  rows.forEach((row, index) => {
    const startDate = readLocalDate(ctx, index, "startDate", row);
    const principal = readMoney(ctx, index, "principalAmount", row);
    const monthly = readMoney(ctx, index, "monthlyAmount", row);
    if (startDate === null || principal === null || monthly === null) return;
    ctx.dflt(index, "updatedAt");
    ctx.dflt(index, "deviceId");
    out.push({
      id: String(row.backupID),
      name: String(row.name),
      ...idEntry(readId(row, "accountID"), "accountId"),
      principalAmountMinor: principal,
      monthlyAmountMinor: monthly,
      tenureMonths: Number(row.tenureMonths),
      startDate,
      isActive: Boolean(row.isActive),
      createdAt: fallback.createdAt,
      updatedAt: fallback.updatedAt,
      deviceId: "import",
    });
  });
  return out;
}

function convertEmiInstallments(
  rows: Row[],
  ctx: ArrayCtx,
  fallback: FallbackTime,
): EMIInstallment[] {
  const out: EMIInstallment[] = [];
  rows.forEach((row, index) => {
    const dueDate = readLocalDate(ctx, index, "dueDate", row);
    const amount = readMoney(ctx, index, "amount", row);
    if (dueDate === null || amount === null) return;
    const paidDate = readOptionalLocalDate(ctx, index, "paidDate", row);
    ctx.dflt(index, "updatedAt");
    ctx.dflt(index, "deviceId");
    out.push({
      id: String(row.backupID),
      ...idEntry(readId(row, "parentID"), "parentId"),
      installmentNumber: Number(row.installmentNumber),
      dueDate,
      amountMinor: amount,
      isPaid: Boolean(row.isPaid),
      ...(paidDate === undefined ? {} : { paidDate }),
      ...idEntry(readId(row, "linkedTransactionID"), "linkedTransactionId"),
      createdAt: fallback.createdAt,
      updatedAt: fallback.updatedAt,
      deviceId: "import",
    });
  });
  return out;
}

function convertCardPayments(rows: Row[], ctx: ArrayCtx, fallback: FallbackTime): CardPayment[] {
  const out: CardPayment[] = [];
  rows.forEach((row, index) => {
    const date = readLocalDate(ctx, index, "date", row);
    const amount = readMoney(ctx, index, "amount", row);
    const extra = readMoney(ctx, index, "extraUnloggedAmount", row);
    if (date === null || amount === null || extra === null) return;
    const type = readEnum(ctx, index, "type", row, V1_CARD_PAYMENT_TYPE);
    if (type === null) return;
    const fee = readOptionalMoney(ctx, index, "feeAmount", row);
    ctx.dflt(index, "updatedAt");
    ctx.dflt(index, "deviceId");
    out.push({
      id: String(row.backupID),
      type,
      amountMinor: amount,
      ...(fee === undefined ? {} : { feeAmountMinor: fee }),
      extraUnloggedAmountMinor: extra,
      ...idEntry(readId(row, "extraAmountCategoryID"), "extraAmountCategoryId"),
      date,
      note: String(row.note),
      ...idEntry(readId(row, "cardID"), "cardId"),
      ...idEntry(readId(row, "sourceAccountID"), "sourceAccountId"),
      ...idEntry(readId(row, "cardTransactionID"), "cardTransactionId"),
      ...idEntry(readId(row, "sourceTransactionID"), "sourceTransactionId"),
      ...idEntry(readId(row, "feeTransactionID"), "feeTransactionId"),
      createdAt: fallback.createdAt,
      updatedAt: fallback.updatedAt,
      deviceId: "import",
    });
  });
  return out;
}

function convertLoans(rows: Row[], ctx: ArrayCtx, fallback: FallbackTime): Loan[] {
  const out: Loan[] = [];
  rows.forEach((row, index) => {
    const startDate = readLocalDate(ctx, index, "startDate", row);
    const principal = readMoney(ctx, index, "principalAmount", row);
    const emi = readMoney(ctx, index, "emiAmount", row);
    if (startDate === null || principal === null || emi === null) return;
    const interestRate = readOptionalNumber(ctx, index, "interestRate", row);
    ctx.dflt(index, "updatedAt");
    ctx.dflt(index, "deviceId");
    out.push({
      id: String(row.backupID),
      name: String(row.name),
      principalAmountMinor: principal,
      ...(interestRate === undefined ? {} : { interestRate }),
      emiAmountMinor: emi,
      tenureMonths: Number(row.tenureMonths),
      startDate,
      ...idEntry(readId(row, "accountID"), "accountId"),
      isActive: Boolean(row.isActive),
      createdAt: fallback.createdAt,
      updatedAt: fallback.updatedAt,
      deviceId: "import",
    });
  });
  return out;
}

function convertLoanInstallments(
  rows: Row[],
  ctx: ArrayCtx,
  fallback: FallbackTime,
): LoanInstallment[] {
  const out: LoanInstallment[] = [];
  rows.forEach((row, index) => {
    const dueDate = readLocalDate(ctx, index, "dueDate", row);
    const amount = readMoney(ctx, index, "amount", row);
    if (dueDate === null || amount === null) return;
    const paidDate = readOptionalLocalDate(ctx, index, "paidDate", row);
    ctx.dflt(index, "updatedAt");
    ctx.dflt(index, "deviceId");
    out.push({
      id: String(row.backupID),
      ...idEntry(readId(row, "parentID"), "parentId"),
      installmentNumber: Number(row.installmentNumber),
      dueDate,
      amountMinor: amount,
      isPaid: Boolean(row.isPaid),
      ...(paidDate === undefined ? {} : { paidDate }),
      ...idEntry(readId(row, "linkedTransactionID"), "linkedTransactionId"),
      createdAt: fallback.createdAt,
      updatedAt: fallback.updatedAt,
      deviceId: "import",
    });
  });
  return out;
}

/* ------------------------------------------------------------------ */
/* Foreign keys (dangling references degrade to unset)                 */
/* ------------------------------------------------------------------ */

const FK_FIELDS: Record<ArrayKey, ReadonlyArray<{ field: string; target: ArrayKey }>> = {
  accounts: [],
  categories: [],
  people: [],
  transactions: [
    { field: "accountID", target: "accounts" },
    { field: "toAccountID", target: "accounts" },
    { field: "categoryID", target: "categories" },
    { field: "paidByPersonID", target: "people" },
    { field: "refundedTransactionID", target: "transactions" },
  ],
  recurringPayments: [
    { field: "categoryID", target: "categories" },
    { field: "accountID", target: "accounts" },
    { field: "personID", target: "people" },
  ],
  recurringOccurrences: [
    { field: "parentID", target: "recurringPayments" },
    { field: "linkedTransactionID", target: "transactions" },
  ],
  investments: [
    { field: "accountID", target: "accounts" },
    { field: "linkedTransactionID", target: "transactions" },
  ],
  investmentOccurrences: [
    { field: "parentID", target: "investments" },
    { field: "linkedTransactionID", target: "transactions" },
  ],
  lendingEntries: [
    { field: "personID", target: "people" },
    { field: "linkedTransactionID", target: "transactions" },
    { field: "sourceTransactionID", target: "transactions" },
  ],
  splitAllocations: [
    { field: "personID", target: "people" },
    { field: "transactionID", target: "transactions" },
    { field: "lendingEntryID", target: "lendingEntries" },
  ],
  creditCardEMIs: [{ field: "accountID", target: "accounts" }],
  emiInstallments: [
    { field: "parentID", target: "creditCardEMIs" },
    { field: "linkedTransactionID", target: "transactions" },
  ],
  loans: [{ field: "accountID", target: "accounts" }],
  loanInstallments: [
    { field: "parentID", target: "loans" },
    { field: "linkedTransactionID", target: "transactions" },
  ],
  cardPayments: [
    { field: "cardID", target: "accounts" },
    { field: "sourceAccountID", target: "accounts" },
    { field: "extraAmountCategoryID", target: "categories" },
    { field: "cardTransactionID", target: "transactions" },
    { field: "sourceTransactionID", target: "transactions" },
    { field: "feeTransactionID", target: "transactions" },
  ],
};

/* ------------------------------------------------------------------ */
/* Assembly                                                            */
/* ------------------------------------------------------------------ */

function readArrays(payload: Row): { arrays: Map<ArrayKey, Row[]>; issues: V1Issue[] } {
  const arrays = new Map<ArrayKey, Row[]>();
  const issues: V1Issue[] = [];
  for (const key of ARRAY_KEYS) {
    const raw = payload[key];
    if (!Array.isArray(raw)) {
      issues.push({ path: key, message: "Expected an array." });
      continue;
    }
    const schema = ARRAY_SCHEMAS[key];
    const rows: Row[] = [];
    raw.forEach((entry, index) => {
      const parsed = schema.safeParse(entry);
      if (!parsed.success) {
        for (const issue of parsed.error.issues) {
          const suffix = issue.path.map(String).join(".");
          issues.push({
            path: suffix.length > 0 ? `${key}[${index}].${suffix}` : `${key}[${index}]`,
            message: issue.message,
          });
        }
        return;
      }
      const row = parsed.data as Row;
      // Unknown source keys are reported, never silently dropped.
      for (const field of Object.keys(row)) {
        if (!KNOWN_KEYS[key].has(field)) {
          issues.push({
            path: `${key}[${index}].${field}`,
            message: "Unsupported field for this backup version.",
            unsupported: true,
          });
        }
      }
      rows.push(row);
    });
    arrays.set(key, rows);
  }
  return { arrays, issues };
}

const KNOWN_KEYS: Record<ArrayKey, ReadonlySet<string>> = {
  accounts: new Set(Object.keys(accountSchema.shape)),
  categories: new Set(Object.keys(categorySchema.shape)),
  transactions: new Set(Object.keys(transactionSchema.shape)),
  people: new Set(Object.keys(personSchema.shape)),
  recurringPayments: new Set(Object.keys(recurringPaymentSchema.shape)),
  recurringOccurrences: new Set(Object.keys(recurringOccurrenceSchema.shape)),
  investments: new Set(Object.keys(investmentSchema.shape)),
  investmentOccurrences: new Set(Object.keys(investmentOccurrenceSchema.shape)),
  lendingEntries: new Set(Object.keys(lendingEntrySchema.shape)),
  creditCardEMIs: new Set(Object.keys(creditCardEmiSchema.shape)),
  emiInstallments: new Set(Object.keys(emiInstallmentSchema.shape)),
  cardPayments: new Set(Object.keys(cardPaymentSchema.shape)),
  splitAllocations: new Set(Object.keys(splitAllocationSchema.shape)),
  loans: new Set(Object.keys(loanSchema.shape)),
  loanInstallments: new Set(Object.keys(loanInstallmentSchema.shape)),
};

/**
 * Full parse: shape → values → duplicates → dangling references → colour
 * assignment. Returns `err` with a field-level `AppError` before any
 * database work happens.
 */
export function parseV1Backup(json: unknown): Result<ParsedV1Backup> {
  if (typeof json !== "object" || json === null || Array.isArray(json)) {
    return err({
      kind: "import",
      code: "import.invalid-backup",
      message: "Backup file is not a JSON object.",
      field: "",
    });
  }
  const payload = json as Row;

  if (payload.version !== 1) {
    return err({
      kind: "import",
      code: "import.unsupported-version",
      message:
        payload.version === undefined
          ? "Backup file has no version field."
          : `Backup version ${String(payload.version)} is not supported.`,
      field: "version",
    });
  }

  const exportedAt = parseInstant(payload.exportedAt);
  if (exportedAt === null) {
    return err(
      invalidBackup([
        {
          path: "exportedAt",
          message: "Backup has no valid exportedAt timestamp (required to synthesise createdAt).",
        },
      ]),
    );
  }
  const fallback: FallbackTime = { createdAt: exportedAt, updatedAt: exportedAt };

  const { arrays, issues } = readArrays(payload);

  // Duplicates are rejected: a `put` would silently overwrite a row.
  for (const key of ARRAY_KEYS) {
    const rows = arrays.get(key);
    if (!rows) continue;
    // v1 rows are keyed by `backupID` (not `id`), so the generic id scanner
    // would silently match nothing here.
    for (const dup of findDuplicateKeys(
      rows,
      (row) => (typeof row.backupID === "string" ? row.backupID : undefined),
      key,
    )) {
      issues.push({ path: `${key}.backupID`, message: `Duplicate id in ${key}: ${dup.id}.` });
    }
  }

  const blocking = issues.filter((issue) => !issue.unsupported);
  if (blocking.length > 0) return err(invalidBackup(blocking));

  /* Dangling references degrade to unset (verified iOS `safeBackupID`). */
  const dangling: DanglingReference[] = [];
  const idSets = new Map<ArrayKey, Set<string>>();
  for (const [key, rows] of arrays) {
    idSets.set(key, new Set(rows.map((row) => String(row.backupID))));
  }
  for (const [key, rows] of arrays) {
    for (const fk of FK_FIELDS[key]) {
      const targetIds = idSets.get(fk.target);
      if (!targetIds) continue;
      for (const row of rows) {
        const value = row[fk.field];
        if (typeof value !== "string" || value.length === 0) continue;
        if (!targetIds.has(value)) {
          dangling.push({
            table: key,
            rowId: String(row.backupID),
            field: fk.field,
            targetId: value,
          });
          delete row[fk.field];
        }
      }
    }
  }

  /* Convert every array once, collecting per-table tallies. */
  const ctxs = new Map<ArrayKey, ArrayCtx>();
  const run = <T>(key: ArrayKey, fn: (rows: Row[], ctx: ArrayCtx) => T): T => {
    const ctx = new ArrayCtx(key);
    ctxs.set(key, ctx);
    return fn(arrays.get(key) ?? [], ctx);
  };

  const entities: ParsedV1Backup["entities"] = {
    accounts: run("accounts", convertAccounts),
    creditLimitGroups: [],
    categories: run("categories", (rows, ctx) => convertCategories(rows, ctx, fallback)),
    people: run("people", convertPeople),
    transactions: run("transactions", (rows, ctx) => convertTransactions(rows, ctx, fallback)),
    recurringPayments: run("recurringPayments", (rows, ctx) =>
      convertRecurringPayments(rows, ctx, fallback),
    ),
    recurringOccurrences: run("recurringOccurrences", (rows, ctx) =>
      convertRecurringOccurrences(rows, ctx, fallback),
    ),
    investments: run("investments", (rows, ctx) => convertInvestments(rows, ctx, fallback)),
    investmentOccurrences: run("investmentOccurrences", (rows, ctx) =>
      convertInvestmentOccurrences(rows, ctx, fallback),
    ),
    lendingEntries: run("lendingEntries", (rows, ctx) =>
      convertLendingEntries(rows, ctx, fallback),
    ),
    splitAllocations: run("splitAllocations", (rows, ctx) =>
      convertSplitAllocations(rows, ctx, fallback),
    ),
    creditCardEMIs: run("creditCardEMIs", (rows, ctx) =>
      convertCreditCardEmis(rows, ctx, fallback),
    ),
    emiInstallments: run("emiInstallments", (rows, ctx) =>
      convertEmiInstallments(rows, ctx, fallback),
    ),
    loans: run("loans", (rows, ctx) => convertLoans(rows, ctx, fallback)),
    loanInstallments: run("loanInstallments", (rows, ctx) =>
      convertLoanInstallments(rows, ctx, fallback),
    ),
    cardPayments: run("cardPayments", (rows, ctx) => convertCardPayments(rows, ctx, fallback)),
  };

  const conversionIssues: V1Issue[] = [];
  for (const ctx of ctxs.values()) conversionIssues.push(...ctx.issues);
  const failed = conversionIssues.filter((issue) => !issue.unsupported);
  if (failed.length > 0) return err(invalidBackup(failed));

  /* Deterministic colour assignment: sorted by id, next index grows (`09` §14.1). */
  const sorted = [...entities.categories].sort((a, b) => a.id.localeCompare(b.id));
  let nextIndex = 0;
  for (const category of sorted) {
    if (category.colorIndex < 0) {
      category.colorIndex = nextIndex;
      nextIndex += 1;
    } else {
      nextIndex = Math.max(nextIndex, category.colorIndex + 1);
    }
  }

  /* Settings: four lists, everything else app defaults (`09` §14.1). */
  let settingsLists: V1SettingsLists | null = null;
  if (payload.settings !== undefined && payload.settings !== null) {
    const parsedSettings = settingsListsSchema.safeParse(payload.settings);
    if (!parsedSettings.success) {
      return err(invalidBackup([{ path: "settings", message: "Expected four string lists." }]));
    }
    settingsLists = {
      gmailSenderTerms: parsedSettings.data.gmailSenderTerms,
      gmailStatementSenderTerms: parsedSettings.data.statementSenderTerms,
      gmailDematSenderTerms: parsedSettings.data.dematSenderTerms,
      ...(parsedSettings.data.upiLogos ? { upiLogos: parsedSettings.data.upiLogos } : {}),
      knownUPIApps: parsedSettings.data.knownUPIApps,
    };
  }

  const defaulted: FieldDefault[] = [];
  for (const ctx of ctxs.values()) defaulted.push(...ctx.defaultEntries());
  // Settings: v1 carries only the four lists (`09` §14.1 default map).
  defaulted.push({ table: "settings", field: "(all except the four lists)", count: 1 });

  return ok({
    entities,
    settingsLists,
    report: {
      defaulted: defaulted.filter((entry) => entry.count > 0),
      unsupportedKeys: issues
        .filter((issue) => issue.unsupported)
        .map((issue) => issue.path.replace(/^\w+\[\d+\]\./, ""))
        .filter((value, index, all) => all.indexOf(value) === index)
        .sort(),
      dangling,
    },
  });
}
