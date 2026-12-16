/**
 * v2 backup format — `09` §14.2: "All entities, all fields, settings,
 * `schemaVersion`, `deviceId`".
 *
 * v2 is the web-native, **strict** counterpart of v1:
 *
 * - rows are the domain JSON as stored: `id` (not `backupID`), paise
 *   integers (`amountMinor`), epoch-millisecond instants, `localDate`
 *   strings — no unit or key translation on either side;
 * - validation is strict (`z.strictObject`): an unknown key, a duplicate id
 *   or a dangling foreign key rejects the file with a field-level error
 *   *before* anything is written — v2 never degrades, repairs or defaults
 *   (`09` §14 risk mitigation: permissive on v1, strict on v2);
 * - `events` are omitted like in v1: the projection is derived (`D-01`) and
 *   is rebuilt by the importer, so a stale file can never poison it;
 * - output is deterministic (`json.ts`, sorted keys).
 *
 * The schemas mirror the domain interfaces field-for-field, so a parsed row
 * is a domain row: the JSON round-trip below only drops `undefined`
 * optional keys (JSON has none) to satisfy `exactOptionalPropertyTypes`
 * without a hand-written converter per table.
 */

import { z } from "zod";

import type { Instant, InvestmentDistribution } from "@/domain/models/entities";
import { isLocalDate } from "@/domain/dates";
import { defaultSettings, type Settings } from "@/domain/models/supporting";
import { portableSettings } from "../settings-boundary";
import { err, ok, type AppError, type Result } from "@/lib/result";

import { ENTITY_STORES, type PanamDatabase } from "../db/schema";
import { findDuplicateKeys } from "../repositories/integrity";
import { investmentAcquisitionSchema } from "../investment-acquisition";
import { investmentPurchaseLinksError } from "../investment-purchase-links";
import { investmentTransferLinksError, investmentTransfersSchema } from "../investment-transfers";
import {
  disposalProvenanceSchema,
  investmentDisposalLinksError,
  investmentDisposalsSchema,
} from "../investment-disposals";
import { validateInvestmentDisposals } from "@/domain/services/investment-disposals";
import {
  investmentDistributionsSchema,
  distributionLinksError,
} from "../investment-distributions";
import { replayDistributions } from "@/domain/services/investment-distributions";
import { sortedStringify } from "./json";
import type { ParsedV1Backup } from "./v1-codec";

/** Entity rows are identical in both codecs; only the wire format differs. */
export type BackupEntities = ParsedV1Backup["entities"];

export type ParsedV2Backup = {
  entities: BackupEntities;
  settings: Settings;
};

/* ------------------------------------------------------------------ */
/* Schemas (strict: unknown keys are errors)                           */
/* ------------------------------------------------------------------ */

const id = z.string().min(1);
const instant = z.number().int();
const localDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const paise = z.number().int(); // integer paise; safe-integer enforced by zod; sign rules per field below
const paiseNonNeg = z.number().int().nonnegative(); // integer paise; no negatives for this field
const flag = z.boolean();
const note = z.string();

const accountType = z.enum(["bank", "cash", "wallet", "creditCard"]);
const cardNetwork = z.enum(["visa", "mastercard", "rupay", "amex", "diners"]);
const transactionType = z.enum([
  "income",
  "expense",
  "selfTransfer",
  "refund",
  "cashWithdrawal",
  "interest",
  "dividend",
  "taxAndFee",
  "adjustment",
]);
const paymentMethod = z.enum(["cash", "upi", "card", "netBanking", "wallet", "other"]);
const cadence = z.enum(["daily", "monthly", "quarterly", "halfYearly", "yearly"]);
const instrumentType = z.enum([
  "mutualFund",
  "stock",
  "epf",
  "gold",
  "silver",
  "chitFund",
  "recurringDeposit",
  "platinum",
  "other",
]);
const lendingKind = z.enum(["lent", "repaymentReceived", "borrowed", "repaymentMade"]);

const investmentValuationSchema = z.strictObject({
  id,
  source: z.string().optional(),
  valuationDate: localDate,
  marketValueMinor: paiseNonNeg,
  confirmed: flag,
  createdAt: instant.optional(),
});
const cardPaymentType = z.enum(["billPayment", "cashAdvance"]);

const base = {
  id,
  createdAt: instant,
  updatedAt: instant,
  deviceId: z.string(),
  deletedAt: instant.optional(),
};

const additionalMethodSchema = z.strictObject({
  method: paymentMethod,
  detail: z.string(),
  amountMinor: paiseNonNeg.optional(),
  upiApp: z.string(),
  accountId: id.optional(),
});

const imageSchema = z
  .string()
  .max(400000)
  .regex(/^data:image\/(?:webp|png);base64,[A-Za-z0-9+/]+=*$/);
const accountSchema = z.strictObject({
  ...base,
  name: z.string(),
  type: accountType,
  balanceMinor: paise,
  creditLimitMinor: paiseNonNeg.optional(),
  statementDay: z.number().int().optional(),
  dueDay: z.number().int().optional(),
  network: cardNetwork.optional(),
  annualFeeMinor: paiseNonNeg.optional(),
  feeWaiverSpendTargetMinor: paiseNonNeg.optional(),
  feeYearStartDate: localDate.optional(),
  logoImage: imageSchema.optional(),
  cardArtwork: imageSchema.optional(),
  lastFourDigits: z.string().optional(),
  statementFetchDay: z.number().int().optional(),
  creditLimitGroupId: id.optional(),
});

const creditLimitGroupSchema = z.strictObject({
  ...base,
  name: z.string(),
  creditLimitMinor: paiseNonNeg,
});

const categorySchema = z.strictObject({
  ...base,
  name: z.string(),
  icon: z.string(),
  isPreset: flag,
  groupName: z.string().optional(),
  colorIndex: z.number().int(),
});

const financialImportEvidenceSchema = z
  .array(
    z.discriminatedUnion("kind", [
      z.strictObject({ kind: z.literal("gmail-alert"), sourceId: z.uuid() }),
      z.strictObject({
        kind: z.enum(["gmail-statement", "manual-statement"]),
        sourceId: z.uuid(),
        rowId: z.uuid(),
      }),
    ]),
  )
  .min(1)
  .refine(
    (links) =>
      new Set(links.map((link) => ("rowId" in link ? link.rowId : link.sourceId))).size ===
      links.length,
    "A source row can only be linked once.",
  );

const transactionSchema = z
  .strictObject({
    ...base,
    amountMinor: paise,
    occurredAt: instant,
    localDate,
    note,
    type: transactionType,
    merchantName: z.string().optional(),
    accountId: id.optional(),
    toAccountId: id.optional(),
    categoryId: id.optional(),
    paymentMethod: paymentMethod.optional(),
    paymentMethodsRaw: z.string().optional(),
    additionalPaymentMethods: z.array(additionalMethodSchema).optional(),
    upiApp: z.string().optional(),
    paidByPersonId: id.optional(),
    isSplit: flag,
    myPortionMinor: paiseNonNeg.optional(),
    isLendingRepayment: flag,
    isCardPaymentSettlement: flag,
    refundedTransactionId: id.optional(),
    financialImportEvidence: financialImportEvidenceSchema.exactOptional(),
    investmentPurchase: z.strictObject({ investmentId: id, lotId: id }).optional(),
    investmentDisposal: disposalProvenanceSchema.exactOptional(),
    investmentDistribution: z.strictObject({ investmentId: id, distributionId: id }).exactOptional(),
  })
  // strict monetary validation (Checkpoint 2B.1 Task 2): integer safe paise;
  // ONLY `adjustment` may carry a signed amount; every other type non-negative.
  .superRefine((tx, ctx) => {
    if (tx.type !== "adjustment" && tx.amountMinor < 0) {
      ctx.addIssue({
        code: "custom",
        path: ["amountMinor"],
        message: "amountMinor must be non-negative unless type is adjustment",
      });
    }
  });

const personSchema = z.strictObject({ ...base, name: z.string() });

const recurringPaymentSchema = z.strictObject({
  ...base,
  name: z.string(),
  expectedAmountMinor: paiseNonNeg,
  cadence,
  startDate: localDate,
  categoryId: id.optional(),
  accountId: id.optional(),
  isSubscription: flag,
  isNecessary: flag.optional(),
  isActive: flag,
  autopayEnabled: flag,
  isIncome: flag,
  cancelledDate: localDate.optional(),
  isPaused: flag,
  pausedDate: localDate.optional(),
  personId: id.optional(),
});

const recurringOccurrenceSchema = z.strictObject({
  ...base,
  parentId: id.optional(),
  dueDate: localDate,
  expectedAmountMinor: paiseNonNeg,
  actualAmountMinor: paiseNonNeg.optional(),
  isPaid: flag,
  paidDate: localDate.optional(),
  isBounced: flag,
  bouncedDate: localDate.optional(),
  linkedTransactionId: id.optional(),
});

const investmentSchema = z
  .strictObject({
    ...base,
    instrumentType,
    name: z.string(),
    amountMinor: paiseNonNeg,
    date: localDate,
    note,
    accountId: id.optional(),
    linkedTransactionId: id.optional(),
    isRecurring: flag,
    isActive: flag,
    isPaused: flag,
    pausedDate: localDate.optional(),
    cadence: cadence.optional(),
    autopayEnabled: flag,
    priorAmountMinor: paiseNonNeg,
    currentValueMinor: paiseNonNeg.optional(),
    lastValuationDate: localDate.optional(),
    upstoxHoldingName: z.string().optional(),
    isin: z.string().optional(),
    symbol: z.string().optional(),
    acquisition: investmentAcquisitionSchema.optional(),
    disposals: investmentDisposalsSchema.exactOptional(),
    transfers: investmentTransfersSchema.exactOptional(),
    distributions: z.optional(investmentDistributionsSchema),
    valuations: z.array(investmentValuationSchema).optional(),
    valuationConflict: z
      .strictObject({
        valuationDate: localDate,
        resolved: flag,
        resolvedValuationId: id.optional(),
        resolvedMarketValueMinor: paiseNonNeg.optional(),
        conflictingAmounts: z.array(paiseNonNeg).nonempty(),
      })
      .optional(),
  })
  // Persistence validation: valuation history entries carry stable ids; a
  // duplicate id would silently overwrite evidence on restore, so reject it
  // before anything is written (v2 is strict, never repairs). Valuation
  // amounts must be safe integers and valuation dates must be real calendar
  // dates — nested entries are not reached by the generic top-level date scan
  // on the backend workspace-command path.
  .superRefine((inv, ctx) => {
    const movements = validateInvestmentDisposals({
      id: inv.id,
      ...(inv.acquisition === undefined ? {} : { acquisition: inv.acquisition }),
      ...(inv.disposals === undefined ? {} : { disposals: inv.disposals }),
      ...(inv.transfers === undefined ? {} : { transfers: inv.transfers }),
      ...(inv.deletedAt === undefined ? {} : { deletedAt: inv.deletedAt }),
    });
    if (!movements.ok)
      ctx.addIssue({
        code: "custom",
        path: [movements.error.code.startsWith("investment.transfer-") ? "transfers" : "disposals"],
        message: movements.error.message,
      });
    const distributions = replayDistributions({
      id: inv.id,
      ...(inv.distributions === undefined
        ? {}
        : { distributions: inv.distributions as readonly InvestmentDistribution[] }),
      ...(inv.deletedAt === undefined ? {} : { deletedAt: inv.deletedAt }),
    });
    if (!distributions.ok)
      ctx.addIssue({ code: "custom", path: ["distributions"], message: distributions.error.message });
    if (inv.lastValuationDate !== undefined && !isLocalDate(inv.lastValuationDate))
      ctx.addIssue({
        code: "custom",
        path: ["lastValuationDate"],
        message: `Invalid calendar date in investment ${inv.id}: ${inv.lastValuationDate}.`,
      });
    if (inv.currentValueMinor !== undefined && !Number.isSafeInteger(inv.currentValueMinor))
      ctx.addIssue({
        code: "custom",
        path: ["currentValueMinor"],
        message: `Unsafe valuation amount in investment ${inv.id}: ${inv.currentValueMinor}.`,
      });
    const conflict = inv.valuationConflict;
    if (conflict) {
      if (!isLocalDate(conflict.valuationDate))
        ctx.addIssue({
          code: "custom",
          path: ["valuationConflict", "valuationDate"],
          message: `Invalid valuation conflict date in investment ${inv.id}: ${conflict.valuationDate}.`,
        });
      if (conflict.resolved && conflict.resolvedMarketValueMinor === undefined)
        ctx.addIssue({
          code: "custom",
          path: ["valuationConflict", "resolvedMarketValueMinor"],
          message: `Resolved valuation conflict in investment ${inv.id} requires a resolved amount.`,
        });
      if (!conflict.resolved && (conflict.resolvedValuationId !== undefined ||
          conflict.resolvedMarketValueMinor !== undefined))
        ctx.addIssue({
          code: "custom",
          path: ["valuationConflict"],
          message: "Resolution values require explicit confirmation.",
        });

      const evidence = (inv.valuations ?? []).filter(
        (entry) => entry.confirmed && entry.valuationDate === conflict.valuationDate,
      );
      const amounts = new Set(evidence.map((entry) => entry.marketValueMinor));
      const recorded = new Set(conflict.conflictingAmounts);
      // New evidence can re-open a resolved conflict. The original amounts
      // and any selected entry must still be backed by the preserved history.
      if (recorded.size < 2 || recorded.size !== conflict.conflictingAmounts.length ||
          [...recorded].some((amount) => !amounts.has(amount)))
        ctx.addIssue({
          code: "custom",
          path: ["valuationConflict", "conflictingAmounts"],
          message: "Valuation conflict amounts must refer to distinct confirmed evidence on this date.",
        });
      if (conflict.resolvedValuationId !== undefined && !evidence.some(
        (entry) => entry.id === conflict.resolvedValuationId &&
          entry.marketValueMinor === conflict.resolvedMarketValueMinor,
      ))
        ctx.addIssue({
          code: "custom",
          path: ["valuationConflict", "resolvedValuationId"],
          message: "Selected valuation must match the confirmed evidence on the conflict date.",
        });
    }
    const vals = inv.valuations;
    if (!vals) return;
    const seen = new Set<string>();
    for (const v of vals) {
      if (!Number.isSafeInteger(v.marketValueMinor))
        ctx.addIssue({
          code: "custom",
          path: ["valuations"],
          message: `Unsafe valuation amount in investment ${inv.id}: ${v.marketValueMinor}.`,
        });
      if (!isLocalDate(v.valuationDate))
        ctx.addIssue({
          code: "custom",
          path: ["valuations"],
          message: `Invalid valuation calendar date in investment ${inv.id}: ${v.valuationDate}.`,
        });
      if (seen.has(v.id)) {
        ctx.addIssue({
          code: "custom",
          path: ["valuations"],
          message: `Duplicate valuation id in investment ${inv.id}: ${v.id}.`,
        });
      }
      seen.add(v.id);
    }
  });

const investmentOccurrenceSchema = z.strictObject({
  ...base,
  parentId: id.optional(),
  dueDate: localDate,
  expectedAmountMinor: paiseNonNeg,
  actualAmountMinor: paiseNonNeg.optional(),
  isContributed: flag,
  contributedDate: localDate.optional(),
  isBounced: flag,
  bouncedDate: localDate.optional(),
  isPaused: flag,
  pausedDate: localDate.optional(),
  linkedTransactionId: id.optional(),
});

const lendingEntrySchema = z.strictObject({
  ...base,
  amountMinor: paiseNonNeg,
  occurredAt: instant,
  localDate,
  note,
  kind: lendingKind,
  personId: id.optional(),
  linkedTransactionId: id.optional(),
  sourceTransactionId: id.optional(),
});

const splitAllocationSchema = z.strictObject({
  ...base,
  amountMinor: paiseNonNeg,
  personId: id.optional(),
  transactionId: id.optional(),
  lendingEntryId: id.optional(),
});

const creditCardEmiSchema = z.strictObject({
  ...base,
  name: z.string(),
  accountId: id.optional(),
  principalAmountMinor: paiseNonNeg,
  monthlyAmountMinor: paiseNonNeg,
  tenureMonths: z.number().int(),
  startDate: localDate,
  isActive: flag,
});

const emiInstallmentSchema = z.strictObject({
  ...base,
  parentId: id.optional(),
  installmentNumber: z.number().int(),
  dueDate: localDate,
  amountMinor: paiseNonNeg,
  isPaid: flag,
  paidDate: localDate.optional(),
  linkedTransactionId: id.optional(),
});

const cardPaymentSchema = z.strictObject({
  ...base,
  type: cardPaymentType,
  amountMinor: paiseNonNeg,
  feeAmountMinor: paiseNonNeg.optional(),
  extraUnloggedAmountMinor: paiseNonNeg,
  extraAmountCategoryId: id.optional(),
  date: localDate,
  note,
  cardId: id.optional(),
  sourceAccountId: id.optional(),
  cardTransactionId: id.optional(),
  sourceTransactionId: id.optional(),
  feeTransactionId: id.optional(),
});

const loanSchema = z.strictObject({
  ...base,
  name: z.string(),
  principalAmountMinor: paiseNonNeg,
  interestRate: z.number().optional(),
  emiAmountMinor: paiseNonNeg,
  tenureMonths: z.number().int(),
  startDate: localDate,
  accountId: id.optional(),
  isActive: flag,
});

const loanInstallmentSchema = z.strictObject({
  ...base,
  parentId: id.optional(),
  installmentNumber: z.number().int(),
  dueDate: localDate,
  amountMinor: paiseNonNeg,
  isPaid: flag,
  paidDate: localDate.optional(),
  linkedTransactionId: id.optional(),
});

const accountMappingSchema = z.strictObject({
  id: id,
  sourceKey: z.string().min(1),
  institution: z.string(),
  accountType: z.enum(["bank", "creditCard"]),
  lastFourDigits: z.string().length(4).nullable(),
  targetAccountId: id,
  confirmedAt: instant,
});

const settingsSchema = z.strictObject({
  id: z.literal("app"),
  salaryDay: z.number().int(),
  salaryDayMode: z.enum(["first", "last", "custom"]),
  autoLockMinutes: z.number().int(),
  biometricLockEnabled: flag,
  autoBackupEnabled: flag,
  autoBackupHour: z.number().int(),
  autopayHour: z.number().int(),
  autoEmailFetchEnabled: flag,
  autoEmailFetchHour: z.number().int(),
  dailyReminderEnabled: flag,
  dailyReminderHour: z.number().int(),
  dailyReminderMinute: z.number().int(),
  gmailSenderTerms: z.string(),
  gmailStatementSenderTerms: z.string(),
  gmailDematSenderTerms: z.string(),
  upiLogos: z.record(z.string(), imageSchema).optional(),
  knownUPIApps: z.string(),
  dashboardSectionOrder: z.array(z.string()),
  dashboardHiddenSections: z.array(z.string()),
  hideAutoRecurringTransactions: flag,
  amountsHidden: flag,
  categoryColorPaletteOrder: z.array(z.number().int()),
  timezone: z.string(),
  currency: z.literal("INR"),
  aiProvider: z.enum(["none", "server", "byok"]),
  // FP-1.1; optional for backwards-compatible v2 parsing of pre-onboarding exports.
  onboardingCompleted: flag.default(false),
  // FI2.6; owner-confirmed statement source-account mappings.
  accountMappings: z.array(accountMappingSchema).default([]),
  // FI2.7; owner-confirmed payment-method mappings. Shares the account-mapping
  // codec (masked identity only) but is a distinct settings group.
  paymentMappings: z.array(accountMappingSchema).default([]),
  updatedAt: instant,
});

export const payloadSchema = z.strictObject({
  schemaVersion: z.literal(2),
  exportedAt: instant,
  deviceId: z.string(),
  accounts: z.array(accountSchema),
  creditLimitGroups: z.array(creditLimitGroupSchema),
  categories: z.array(categorySchema),
  transactions: z.array(transactionSchema),
  people: z.array(personSchema),
  recurringPayments: z.array(recurringPaymentSchema),
  recurringOccurrences: z.array(recurringOccurrenceSchema),
  investments: z.array(investmentSchema),
  investmentOccurrences: z.array(investmentOccurrenceSchema),
  lendingEntries: z.array(lendingEntrySchema),
  splitAllocations: z.array(splitAllocationSchema),
  creditCardEMIs: z.array(creditCardEmiSchema),
  emiInstallments: z.array(emiInstallmentSchema),
  cardPayments: z.array(cardPaymentSchema),
  loans: z.array(loanSchema),
  loanInstallments: z.array(loanInstallmentSchema),
  settings: settingsSchema,
});

/* ------------------------------------------------------------------ */
/* Foreign keys (web field names)                                      */
/* ------------------------------------------------------------------ */

type EntityKey = keyof BackupEntities;

const FK_FIELDS: Record<EntityKey, ReadonlyArray<{ field: string; target: EntityKey }>> = {
  accounts: [],
  categories: [],
  creditLimitGroups: [],
  people: [],
  transactions: [
    { field: "accountId", target: "accounts" },
    { field: "toAccountId", target: "accounts" },
    { field: "categoryId", target: "categories" },
    { field: "paidByPersonId", target: "people" },
    { field: "refundedTransactionId", target: "transactions" },
  ],
  recurringPayments: [
    { field: "categoryId", target: "categories" },
    { field: "accountId", target: "accounts" },
    { field: "personId", target: "people" },
  ],
  recurringOccurrences: [
    { field: "parentId", target: "recurringPayments" },
    { field: "linkedTransactionId", target: "transactions" },
  ],
  investments: [
    { field: "accountId", target: "accounts" },
    { field: "linkedTransactionId", target: "transactions" },
  ],
  investmentOccurrences: [
    { field: "parentId", target: "investments" },
    { field: "linkedTransactionId", target: "transactions" },
  ],
  lendingEntries: [
    { field: "personId", target: "people" },
    { field: "linkedTransactionId", target: "transactions" },
    { field: "sourceTransactionId", target: "transactions" },
  ],
  splitAllocations: [
    { field: "personId", target: "people" },
    { field: "transactionId", target: "transactions" },
    { field: "lendingEntryId", target: "lendingEntries" },
  ],
  creditCardEMIs: [{ field: "accountId", target: "accounts" }],
  emiInstallments: [
    { field: "parentId", target: "creditCardEMIs" },
    { field: "linkedTransactionId", target: "transactions" },
  ],
  loans: [{ field: "accountId", target: "accounts" }],
  loanInstallments: [
    { field: "parentId", target: "loans" },
    { field: "linkedTransactionId", target: "transactions" },
  ],
  cardPayments: [
    { field: "extraAmountCategoryId", target: "categories" },
    { field: "cardId", target: "accounts" },
    { field: "sourceAccountId", target: "accounts" },
    { field: "cardTransactionId", target: "transactions" },
    { field: "sourceTransactionId", target: "transactions" },
    { field: "feeTransactionId", target: "transactions" },
  ],
};

/* ------------------------------------------------------------------ */
/* Parse (strict)                                                      */
/* ------------------------------------------------------------------ */

type Issue = { path: string; message: string };

function invalidBackup(issues: readonly Issue[]): AppError {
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

type MembershipAccount = Pick<z.infer<typeof accountSchema>, "type" | "deletedAt" | "creditLimitGroupId">;
type MembershipGroup = Pick<z.infer<typeof creditLimitGroupSchema>, "id" | "deletedAt">;

function creditLimitMembershipIssue(
  accounts: readonly MembershipAccount[],
  groups: readonly MembershipGroup[],
): Issue | undefined {
  const groupIds = new Set(groups.map(({ id }) => id));
  const memberGroups = new Set<string>();
  for (const [index, account] of accounts.entries()) {
    if (account.creditLimitGroupId === undefined) continue;
    if (account.type !== "creditCard" || account.deletedAt !== undefined || !groupIds.has(account.creditLimitGroupId))
      return {
        path: `accounts[${index}].creditLimitGroupId`,
        message: "A shared limit must reference an existing group from an active credit card.",
      };
    memberGroups.add(account.creditLimitGroupId);
  }
  for (const [index, group] of groups.entries()) {
    if (group.deletedAt !== undefined || !memberGroups.has(group.id))
      return {
        path: `creditLimitGroups[${index}]`,
        message: "A shared credit-limit group must have an active member.",
      };
  }
}

/**
 * Validates a v2 file end to end. Any unknown key, duplicate id or dangling
 * reference returns `err` with field-level issues; nothing touches the
 * database before this returns `ok`.
 */
export function parseV2Backup(json: unknown): Result<ParsedV2Backup> {
  if (typeof json !== "object" || json === null || Array.isArray(json)) {
    return err({
      kind: "import",
      code: "import.invalid-backup",
      message: "Backup file is not a JSON object.",
      field: "",
    });
  }

  const parsed = payloadSchema.safeParse({ creditLimitGroups: [], ...json });
  if (!parsed.success) {
    return err(
      invalidBackup(
        parsed.error.issues.map((issue) => ({
          path: issue.path.map(String).join("."),
          message: issue.message,
        })),
      ),
    );
  }
  const payload = parsed.data;

  // Duplicate ids: a `put` would silently overwrite a row.
  const duplicates: Issue[] = [];
  for (const key of Object.keys(FK_FIELDS) as EntityKey[]) {
    const rows = payload[key] as ReadonlyArray<{ id: string }>;
    for (const dup of findDuplicateKeys(rows, (row) => row.id, key)) {
      duplicates.push({ path: `${key}.id`, message: `Duplicate id in ${key}: ${dup.id}.` });
    }
  }
  for (const dup of findDuplicateKeys(
    payload.transactions.flatMap((row) => row.financialImportEvidence ?? []),
    (link) => ("rowId" in link ? link.rowId : link.sourceId),
    "transactions",
  )) {
    duplicates.push({
      path: "transactions.financialImportEvidence",
      message: `The same source row is linked to multiple transactions (${dup.id}).`,
    });
  }
  if (duplicates.length > 0) return err(invalidBackup(duplicates));

  // Dangling references: strict on v2 — unset is a repair, so reject instead.
  const idSets = new Map<EntityKey, Set<string>>();
  for (const key of Object.keys(FK_FIELDS) as EntityKey[]) {
    const rows = payload[key] as ReadonlyArray<{ id: string }>;
    idSets.set(key, new Set(rows.map((row) => row.id)));
  }
  const dangling: Issue[] = [];
  for (const key of Object.keys(FK_FIELDS) as EntityKey[]) {
    const rows = payload[key] as Array<Record<string, unknown>>;
    for (const fk of FK_FIELDS[key]) {
      const targets = idSets.get(fk.target);
      if (!targets) continue;
      rows.forEach((row, index) => {
        const value = row[fk.field];
        if (typeof value === "string" && value.length > 0 && !targets.has(value)) {
          dangling.push({
            path: `${key}[${index}].${fk.field}`,
            message: `References a missing ${fk.target} row (${value}).`,
          });
        }
      });
    }
  }
  if (dangling.length > 0) return err(invalidBackup(dangling));

  const membershipIssue = creditLimitMembershipIssue(payload.accounts, payload.creditLimitGroups);
  if (membershipIssue) return err(invalidBackup([membershipIssue]));

  // Schema-mirrored shapes: the round-trip only drops `undefined` keys.
  const entities = JSON.parse(
    JSON.stringify({
      accounts: payload.accounts,
      creditLimitGroups: payload.creditLimitGroups,
      categories: payload.categories,
      transactions: payload.transactions,
      people: payload.people,
      recurringPayments: payload.recurringPayments,
      recurringOccurrences: payload.recurringOccurrences,
      investments: payload.investments,
      investmentOccurrences: payload.investmentOccurrences,
      lendingEntries: payload.lendingEntries,
      splitAllocations: payload.splitAllocations,
      creditCardEMIs: payload.creditCardEMIs,
      emiInstallments: payload.emiInstallments,
      cardPayments: payload.cardPayments,
      loans: payload.loans,
      loanInstallments: payload.loanInstallments,
    }),
  ) as unknown as BackupEntities;

  if (entities.investments.some(({ acquisition }) => acquisition?.lots.some(({ purchase }) => purchase)) ||
      entities.transactions.some(({ investmentPurchase }) => investmentPurchase)) {
    const error = investmentPurchaseLinksError(entities);
    if (error) return err(invalidBackup([{ path: "investments.acquisition", message: error }]));
  }
  if (
    entities.investments.some(({ disposals }) => disposals?.length) ||
    entities.transactions.some(({ investmentDisposal }) => investmentDisposal)
  ) {
    const error = investmentDisposalLinksError(entities);
    if (error) return err(invalidBackup([{ path: "investments.disposals", message: error }]));
  }
  if (
    entities.investments.some(({ acquisition, distributions }) => distributions?.length ||
      acquisition?.lots.some(({ reinvestmentFrom }) => reinvestmentFrom)) ||
    entities.transactions.some(({ investmentDistribution }) => investmentDistribution)
  ) {
    const error = distributionLinksError(entities);
    if (error) return err(invalidBackup([{ path: "investments.distributions", message: error }]));
  }
  if (entities.investments.some(({ transfers }) => transfers?.length)) {
    const error = investmentTransferLinksError(entities.investments, entities.accounts);
    if (error) return err(invalidBackup([{ path: "investments.transfers", message: error }]));
  }
  return ok({ entities, settings: payload.settings as Settings });
}

/* ------------------------------------------------------------------ */
/* Export                                                              */
/* ------------------------------------------------------------------ */

export type V2ExportOptions = {
  /** `exportedAt` (epoch ms). Defaults to now. */
  now?: Instant;
  /** Top-level writer identity; row `deviceId`s are exported as stored. */
  deviceId?: string;
};

/** Serialises the whole database as a v2 backup file. */
export async function exportV2Backup(
  db: PanamDatabase,
  options: V2ExportOptions = {},
): Promise<string> {
  const exportedAt = options.now ?? Date.now();
  const deviceId = options.deviceId ?? "web";
  const [
    accounts,
    categories,
    transactions,
    people,
    recurringPayments,
    recurringOccurrences,
    investments,
    investmentOccurrences,
    lendingEntries,
    splitAllocations,
    creditCardEMIs,
    emiInstallments,
    cardPayments,
    loans,
    loanInstallments,
    creditLimitGroups,
    settings,
  ] = await db.transaction("r", [...ENTITY_STORES, "settings"], () => Promise.all([
    db.accounts.toArray(),
    db.categories.toArray(),
    db.transactions.toArray(),
    db.people.toArray(),
    db.recurringPayments.toArray(),
    db.recurringOccurrences.toArray(),
    db.investments.toArray(),
    db.investmentOccurrences.toArray(),
    db.lendingEntries.toArray(),
    db.splitAllocations.toArray(),
    db.creditCardEMIs.toArray(),
    db.emiInstallments.toArray(),
    db.cardPayments.toArray(),
    db.loans.toArray(),
    db.loanInstallments.toArray(),
    db.creditLimitGroups.toArray(),
    db.settings.get("app"),
  ]));
  const membershipIssue = creditLimitMembershipIssue(accounts, creditLimitGroups);
  if (membershipIssue) throw new Error(membershipIssue.message);

  const payload = {
    schemaVersion: 2,
    exportedAt,
    deviceId,
    accounts,
    creditLimitGroups,
    categories,
    transactions,
    people,
    recurringPayments,
    recurringOccurrences,
    investments,
    investmentOccurrences,
    lendingEntries,
    splitAllocations,
    creditCardEMIs,
    emiInstallments,
    cardPayments,
    loans,
    loanInstallments,
    settings: portableSettings(settings ?? defaultSettings(exportedAt)),
  };

  return sortedStringify(payload);
}
