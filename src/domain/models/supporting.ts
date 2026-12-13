/**
 * Supporting (non-financial) tables — `09` §5.3.
 *
 * These types sit beside the entity model because the application layer and
 * the backup codecs both treat them as the canonical shape:
 *
 * - `Settings` is one row (`id: "app"`) holding every key from `04` §3
 *   (D-22). `localStorage` is never used for settings.
 * - `SecretRecord` holds AES-GCM ciphertext only (D-05); plaintext never
 *   leaves the encryption service.
 * - `ImportBatch` / `ImportCandidate` persist review queues (D-21).
 * - `JobRun` is the compare-and-set claim row for the on-open scheduler
 *   (D-12).
 * - `SyncLogEntry` is a no-op outbox prepared by D-24; nothing writes it in
 *   v1.
 *
 * `parityMode` is deliberately absent: D-09 (approved 2026-12-01) says no
 * `parityMode` flag ships in v1.
 */

import type { AccountType, Instant, LocalDate, UUID } from "./entities";

export type SettingsId = "app";

/** A persistent, owner-confirmed mapping from a statement source account to a Panam account.
 *
 * The source account is identified by reliable, masked evidence only (normalised institution,
 * account type and masked last-four digits). Full account/card numbers are never stored. A mapping
 * is created or replaced only through explicit user confirmation; it is never learned automatically.
 */
export interface AccountMapping {
  id: UUID;
  /** Stable key derived from normalised institution + account type + masked last four digits. */
  sourceKey: string;
  institution: string;
  accountType: Extract<AccountType, "bank" | "creditCard">;
  /** Masked evidence only; null when the statement did not carry usable last-four digits. */
  lastFourDigits: string | null;
  targetAccountId: UUID;
  confirmedAt: Instant;
  // JSON-serialisable shape so the settings row stays assignable to `Record<string, JSONType>`
  // used by the cloud settings sync path. Every field is a JSON primitive.
  [key: string]: string | number | boolean | null;
}

/** Minimal evidence used to derive a mapping source key. Full identifiers are never fabricated. */
export type AccountMappingSource = {
  institution: string | null;
  accountType: Extract<AccountType, "bank" | "creditCard">;
  lastFourDigits: string | null;
};

export type SalaryDayMode = "first" | "last" | "custom";

export type AiProvider = "none" | "server" | "byok";

export interface Settings {
  id: SettingsId;
  salaryDay: number;
  salaryDayMode: SalaryDayMode;
  autoLockMinutes: number;
  biometricLockEnabled: boolean;
  autoBackupEnabled: boolean;
  autoBackupHour: number;
  autopayHour: number;
  autoEmailFetchEnabled: boolean;
  /** Fixed at 22 for parity with `AppSettings.autoEmailFetchHour`. */
  autoEmailFetchHour: number;
  dailyReminderEnabled: boolean;
  dailyReminderHour: number;
  dailyReminderMinute: number;
  gmailSenderTerms: string;
  gmailStatementSenderTerms: string;
  gmailDematSenderTerms: string;
  upiLogos?: Record<string, string> | undefined;
  knownUPIApps: string;
  /** Empty means "use the built-in order" (iOS `DashboardView` behaviour). */
  dashboardSectionOrder: string[];
  dashboardHiddenSections: string[];
  hideAutoRecurringTransactions: boolean;
  amountsHidden: boolean;
  categoryColorPaletteOrder: number[];
  timezone: string;
  currency: "INR";
  aiProvider: AiProvider;
  /** FP-1.1 local onboarding; no app identity or backend account. */
  onboardingCompleted: boolean;
  /** Owner-confirmed statement source-account → Panam account mappings (FI2.6). */
  accountMappings: AccountMapping[];
  /** Owner-confirmed payment-method → Panam account mappings (FI2.7).
   *
   * Reuses the `AccountMapping` shape (masked institution + instrument type +
   * masked last-four digits → target account) but is a distinct settings group
   * so statement-source identity and transaction payment identity are never
   * conflated. Full identifiers are never stored.
   */
  paymentMappings: AccountMapping[];
  updatedAt: Instant;
}

/** A partial settings write; `undefined` clears an optional-free field. */
export type SettingsPatch = Partial<Omit<Settings, "id">>;

export type SecretKind = "pdfStatement" | "pdfDemat" | "aiApiKey" | "oauth" | "appLock";

export interface SecretRecord {
  id: UUID;
  kind: SecretKind;
  /** e.g. card last-4 or sender. Never a secret value. */
  refId?: string;
  ciphertext: ArrayBuffer;
  iv: Uint8Array<ArrayBuffer>;
  createdAt: Instant;
}

export type ImportBatchKind = "email" | "statement" | "demat";

export type ImportBatchStatus = "fetching" | "review" | "done" | "failed" | "expired";

export interface ImportBatch {
  id: UUID;
  kind: ImportBatchKind;
  status: ImportBatchStatus;
  createdAt: Instant;
  sourceLabel: string;
  error?: string;
}

export type ImportCandidateKind = "transaction" | "statementLine" | "holding";

export type ImportCandidateStatus = "pending" | "accepted" | "rejected" | "edited";

export interface ImportCandidate {
  id: UUID;
  batchId: UUID;
  kind: ImportCandidateKind;
  status: ImportCandidateStatus;
  /** Dedupe key. */
  fingerprint: string;
  payload: unknown;
  createdAt: Instant;
}

export type JobRunResult = "ok" | "error" | "skipped";

export interface JobRun {
  /** `'autopay' | 'autoBackup' | 'autoEmailFetch' | 'statementCheck:<id>'`. */
  id: string;
  lastRunAt?: Instant;
  lastRunLocalDate?: LocalDate;
  lastResult: JobRunResult;
  error?: string;
  /** Provenance for runs written on this device after CL10.2. */
  deviceLocal?: true;
}

export interface SyncLogEntry {
  id: UUID;
  entity: string;
  entityId: UUID;
  op: "upsert" | "delete";
  at: Instant;
  deviceId: string;
}

export interface MetaRow {
  key: string;
  value: unknown;
}

/** Newline-joined default transaction-alert senders (`AppSettings`). */
export const DEFAULT_GMAIL_SENDER_TERMS = [
  "alerts@hdfcbank.bank.in",
  "nachautoemailer@hdfcbank.bank.in",
  "alerts@axis.bank.in",
  "alerts@dcb.bank.in",
  "onlinesbicard@sbicard.com",
  "alerts@notification.my.rbl.bank.in",
].join("\n");

/** Newline-joined default known UPI apps (`AppSettings.knownUPIAppsDefault`). */
export const DEFAULT_KNOWN_UPI_APPS = [
  "Google Pay",
  "PhonePe",
  "Paytm",
  "BHIM",
  "Amazon Pay",
  "CRED",
].join("\n");

/**
 * App defaults for every settings key that `04` §3.1 records, plus the
 * `09` §5.3 additions. Statement/demat sender terms seed empty exactly like
 * iOS; dashboard lists seed empty so the UI falls back to the built-in order.
 */
export function defaultSettings(now: Instant): Settings {
  return {
    id: "app",
    salaryDay: 1,
    salaryDayMode: "first",
    autoLockMinutes: 5,
    biometricLockEnabled: true,
    autoBackupEnabled: false,
    autoBackupHour: 3,
    autopayHour: 6,
    autoEmailFetchEnabled: true,
    autoEmailFetchHour: 22,
    dailyReminderEnabled: false,
    dailyReminderHour: 22,
    dailyReminderMinute: 0,
    gmailSenderTerms: DEFAULT_GMAIL_SENDER_TERMS,
    gmailStatementSenderTerms: "",
    gmailDematSenderTerms: "",
    knownUPIApps: DEFAULT_KNOWN_UPI_APPS,
    dashboardSectionOrder: [],
    dashboardHiddenSections: [],
    hideAutoRecurringTransactions: false,
    amountsHidden: false,
    categoryColorPaletteOrder: [],
    timezone: "Asia/Kolkata",
    currency: "INR",
    aiProvider: "none",
    onboardingCompleted: false,
    accountMappings: [],
    paymentMappings: [],
    updatedAt: now,
  };
}

/** The four `SettingsBackup` lists carried by an iOS v1 backup (`04` §3.5). */
export type V1SettingsLists = Pick<
  Settings,
  | "gmailSenderTerms"
  | "gmailStatementSenderTerms"
  | "gmailDematSenderTerms"
  | "knownUPIApps"
  | "upiLogos"
>;
