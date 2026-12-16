"use client";

import { hostedFetch } from "@/lib/hosted-integrations";
import Link from "next/link";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { z } from "zod";

import { isLocalDate } from "@/domain/dates";
import type { Account, PaymentMethod, Transaction } from "@/domain/models/entities";
import type { AccountMapping, AccountMappingSource } from "@/domain/models/supporting";
import type { RepoContext } from "@/data/repositories/run";
import { hasEvidence, sourceKey, targetIsUnambiguous } from "@/data/repositories/account-mappings";
import { parseStatementDocument, type StatementFacts } from "@/domain/import/statementDocument";
import { isStatementLineMatched } from "@/domain/import/statementReconciler";
import { formatPaise, parseRupees } from "@/domain/money";
import { PAYMENT_METHOD_LABEL, isPaymentMethodCompatible } from "@/domain/services/payment-method";
import { accountsRepository } from "@/data/repositories/accounts";
import { accountMappingsRepository } from "@/data/repositories/account-mappings";
import { categoriesRepository } from "@/data/repositories/categories";
import { transactionsRepository } from "@/data/repositories/transactions";
import { isDownloadedWorkspace } from "@/data/repositories/cloud-workspace";
import { hasQueuedWorkspaceChanges } from "@/data/repositories/workspace-sync";
import { emailReviews } from "@/lib/transaction-email-review";
import { statementMatchesSchema, type DuplicateDecision } from "@/lib/import-duplicate-review";
import {
  approveResultSchema,
  defaultTypeForLine,
  factsToInput,
  lineToInput,
  paymentMethods,
  requiresSpecializedWorkflow,
  statementLineTypes,
  statementReconciliationSchema,
  statementStatus,
  statementSourceSubmittedEvent,
  statementsSchema,
  STATEMENT_STATUS_LABEL,
  typeAllowedForDirection,
  UNKNOWN_LABEL,
  unlockResultSchema,
  savedPasswordResultSchema,
  savedPasswordsSchema,
  type SavedPassword,
  type SavedPasswordScope,
  type Statement,
  type StatementDraft,
  type StatementFactsInput,
  type StatementLineType,
  type StatementOutcome,
  type StatementReconciliation,
  type StatementSectionReview,
  type StatementSourceIdentity,
  type StoredStatementLine,
} from "@/lib/statement-review";
import { TYPE_LABEL } from "@/components/transactions/type-label";
import { TransactionSelect } from "@/components/transactions/transaction-select";
import { Button } from "@/components/ui/button";
import { DeleteButton } from "@/components/ui/icon-action-button";
import { controlClass } from "@/components/ui/finance";
import { useRepoContext } from "@/state/use-repo-context";
import { workspaceSyncRequestedEvent } from "@/state/use-workspace-sync";
import { RestoreImportSource } from "./restore-import-source";
import type { FinancialImportsClient } from "./financial-imports";

const STATEMENT_ENDPOINT = "/statements";
const RAW_STATEMENT_ENDPOINT = "/api/financial-imports/statements";
const MAX_PDF_BYTES = 4 * 1024 * 1024;
const PAGE_SIZE = 20;
const inputClass = `${controlClass} w-full`;
type StatementMatchReview = z.infer<typeof statementMatchesSchema> & {
  lineId: string;
  revision: string;
};

/** Dispatched by Financial Imports history to add a staged Gmail PDF. */
export const STAGED_STATEMENT_EVENT = "panam:add-staged-statement";

type AccountOption = {
  id: string;
  name: string;
  type: "bank" | "creditCard";
  lastFourDigits?: string | undefined;
  methods: PaymentMethod[];
};
type CategoryOption = { id: string; name: string };

type EditableLine = {
  key: string;
  sourceLineId?: string | undefined;
  amountText: string;
  isCredit: boolean;
  localDate: string;
  description: string;
  lastFourDigits: string;
  sourceText?: string | undefined;
  sourceLine?: number | undefined;
  type: StatementLineType;
  accountId: string | null;
  categoryId: string | null;
  paymentMethod: PaymentMethod | null;
  decision: "ignored" | "imported" | null;
  transactionId: string | null;
};

let keySeq = 0;
const nextKey = () => `line-${++keySeq}`;

function emptyFacts(): StatementFactsInput {
  return {
    institution: null,
    accountLastFour: null,
    statementDate: null,
    periodStart: null,
    periodEnd: null,
    openingBalance: null,
    closingBalance: null,
    totalDue: null,
    minimumDue: null,
    dueDate: null,
    creditLimit: null,
    availableCredit: null,
    rewardPoints: null,
    emiSummary: null,
    currency: null,
  };
}

function factsFromStatement(statement: Statement): StatementFactsInput {
  const meta = statement.metadata;
  if (!meta) return emptyFacts();
  return {
    institution: meta.institution ?? null,
    accountLastFour: meta.accountLastFour ?? null,
    statementDate: meta.statementDate ?? null,
    periodStart: meta.periodStart ?? null,
    periodEnd: meta.periodEnd ?? null,
    openingBalance: meta.openingBalance ?? null,
    closingBalance: meta.closingBalance ?? null,
    totalDue: meta.totalDue ?? null,
    minimumDue: meta.minimumDue ?? null,
    dueDate: meta.dueDate ?? null,
    creditLimit: meta.creditLimit ?? null,
    availableCredit: meta.availableCredit ?? null,
    rewardPoints: meta.rewardPoints ?? null,
    emiSummary: meta.emiSummary ?? null,
    currency: meta.currency ?? null,
  };
}

function amountTextOf(minor: number | null | undefined): string {
  if (minor === null || minor === undefined) return "";
  const digits = String(minor).padStart(3, "0");
  return `${digits.slice(0, -2)}.${digits.slice(-2)}`;
}
function minorToText(value: number | null | undefined): string {
  if (value === null || value === undefined) return "";
  const negative = value < 0;
  const digits = String(Math.abs(value)).padStart(3, "0");
  return `${negative ? "-" : ""}${digits.slice(0, -2)}.${digits.slice(-2)}`;
}
function parseAmount(text: string): number | null {
  if (!text.trim()) return null;
  const parsed = parseRupees(text.trim());
  return parsed.ok && parsed.value > 0 ? parsed.value : null;
}
function parseMinor(text: string): number | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const negative = trimmed.startsWith("-");
  const body = negative ? trimmed.slice(1) : trimmed;
  const parsed = parseRupees(body, { allowZero: true });
  if (!parsed.ok) return null;
  return negative ? -parsed.value : parsed.value;
}
function fmtDate(value: string | null | undefined): string | null {
  return value && isLocalDate(value) ? value : null;
}
function moneyOrNull(value: number | null | undefined): string | null {
  return value === null || value === undefined ? null : formatPaise(value);
}

function lineFromStored(line: StoredStatementLine, defaultAccountId: string | null): EditableLine {
  const base = line.confirmed ?? line.extracted;
  const amountMinor = typeof base.amountMinor === "number" ? base.amountMinor : null;
  return {
    key: nextKey(),
    sourceLineId: line.id,
    amountText: amountTextOf(amountMinor),
    isCredit: base.isCredit,
    localDate: base.localDate ?? "",
    description: base.description ?? "",
    lastFourDigits: base.lastFourDigits ?? "",
    sourceText: base.sourceText,
    sourceLine: base.sourceLine,
    type:
      line.confirmed && (statementLineTypes as readonly string[]).includes(line.confirmed.type)
        ? (line.confirmed.type as StatementLineType)
        : defaultTypeForLine(base.isCredit),
    accountId: line.confirmed?.accountId ?? defaultAccountId,
    categoryId: line.confirmed?.categoryId ?? null,
    paymentMethod: line.confirmed?.paymentMethod ?? null,
    decision: line.decision,
    transactionId: line.transactionId,
  };
}

function accountLabel(accounts: AccountOption[], id: string | null): string {
  const account = accounts.find((a) => a.id === id);
  if (!account) return UNKNOWN_LABEL;
  return `${account.name}${account.lastFourDigits ? ` •••• ${account.lastFourDigits}` : ""}`;
}
function scopeLabel(scope: SavedPasswordScope, accounts: AccountOption[]): string {
  return [
    scope.accountId ? accountLabel(accounts, scope.accountId) : "Any account",
    scope.institutionKey ? `Institution ${scope.institutionKey}` : "Any institution",
    scope.ruleId ? "Linked rule" : "Any rule",
  ].join(" · ");
}

// ---------------------------------------------------------------------------
// Small UI pieces
// ---------------------------------------------------------------------------

function Choice({
  title,
  value,
  change,
  children,
  disabled,
}: {
  title: string;
  value: string;
  change: (value: string) => void;
  children: React.ReactNode;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <fieldset disabled={disabled} className={disabled ? "opacity-60" : undefined}>
      <label htmlFor={id}>{title}</label>
      <TransactionSelect
        id={id}
        aria-label={title}
        value={value}
        onChange={(event) => change(event.target.value)}
      >
        <option value="">Select…</option>
        {children}
      </TransactionSelect>
    </fieldset>
  );
}

function Badge({ tone, children }: { tone: "amber" | "muted"; children: React.ReactNode }) {
  return (
    <span
      className={
        tone === "amber"
          ? "rounded border border-amber-500/50 px-1.5 py-0.5 text-xs"
          : "rounded border px-1.5 py-0.5 text-xs text-muted-foreground"
      }
    >
      {children}
    </span>
  );
}

function SummaryItem({ label, value }: { label: string; value: string | null | undefined }) {
  return (
    <div className="min-w-0">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="break-words">{value && value !== "" ? value : UNKNOWN_LABEL}</dd>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Facts editor
// ---------------------------------------------------------------------------

const FACT_FIELDS: {
  key: keyof StatementFactsInput;
  label: string;
  kind: "text" | "date" | "money" | "int";
}[] = [
  { key: "institution", label: "Institution", kind: "text" },
  { key: "accountLastFour", label: "Account identifier (last 4 digits)", kind: "text" },
  { key: "statementDate", label: "Statement date", kind: "date" },
  { key: "periodStart", label: "Statement period start", kind: "date" },
  { key: "periodEnd", label: "Statement period end", kind: "date" },
  { key: "openingBalance", label: "Opening balance (INR)", kind: "money" },
  { key: "closingBalance", label: "Closing balance (INR)", kind: "money" },
  { key: "totalDue", label: "Total due (INR)", kind: "money" },
  { key: "minimumDue", label: "Minimum due (INR)", kind: "money" },
  { key: "dueDate", label: "Payment due date", kind: "date" },
  { key: "creditLimit", label: "Credit limit (INR)", kind: "money" },
  { key: "availableCredit", label: "Available credit (INR)", kind: "money" },
  { key: "rewardPoints", label: "Reward points", kind: "int" },
  { key: "emiSummary", label: "EMI summary", kind: "text" },
  { key: "currency", label: "Currency", kind: "text" },
];
const MONEY_KEYS = new Set<keyof StatementFactsInput>([
  "openingBalance",
  "closingBalance",
  "totalDue",
  "minimumDue",
  "creditLimit",
  "availableCredit",
]);

// ---------------------------------------------------------------------------
// Statement card
// ---------------------------------------------------------------------------

function StatementCard({
  statement,
  client,
  accounts,
  categories,
  transactions,
  localAccounts,
  ctx,
  busy,
  ruleId,
  onChanged,
  onOutcomes,
  onSavedPassword,
  onRemoveSavedPassword,
  onError,
  guardApproval,
}: {
  statement: Statement;
  client: FinancialImportsClient;
  accounts: AccountOption[];
  categories: CategoryOption[];
  transactions: Transaction[];
  localAccounts: Account[];
  ctx: RepoContext | null;
  busy: boolean;
  ruleId: string | null;
  onChanged: () => void;
  onOutcomes: (outcomes: StatementOutcome[]) => void;
  onSavedPassword: (entry: SavedPassword) => void;
  onRemoveSavedPassword: (id: string) => void;
  onError: (message: string) => void;
  guardApproval: () => Promise<boolean>;
}) {
  const persistedFacts = useMemo(() => factsFromStatement(statement), [statement]);
  const [facts, setFacts] = useState<StatementFactsInput>(persistedFacts);
  const [factTexts, setFactTexts] = useState<Record<string, string>>({});
  const [confirmedFields, setConfirmedFields] = useState<string[]>([]);
  const [provenance, setProvenance] = useState<Record<string, unknown>>({});
  const [accountId, setAccountId] = useState<string | null>(null);
  const [unlockedIdentity, setUnlockedIdentity] = useState<StatementSourceIdentity | null>(null);
  const identity = statement.sourceIdentity ?? unlockedIdentity;
  const mappingSource: AccountMappingSource | null = identity?.instrument
    ? {
        institution: identity.institution,
        accountType: identity.instrument,
        lastFourDigits: identity.accountLastFour,
      }
    : null;
  const [lines, setLines] = useState<EditableLine[]>([]);
  const [discrepancies, setDiscrepancies] = useState<string[]>([]);
  const [rejectedCount, setRejectedCount] = useState(0);
  const [matchedCount, setMatchedCount] = useState(0);
  const [incompleteExtraction, setIncompleteExtraction] = useState(false);
  const [passwordRequired, setPasswordRequired] = useState(false);
  const [malformed, setMalformed] = useState(false);
  const [sessionUnlocked, setSessionUnlocked] = useState(false);
  const [awaitingSections, setAwaitingSections] = useState(false);
  const [password, setPassword] = useState("");
  const [unlocking, setUnlocking] = useState(false);
  const [unlockError, setUnlockError] = useState("");
  const [remember, setRemember] = useState(false);
  const [rememberScope, setRememberScope] = useState<SavedPasswordScope>({
    accountId: null,
    ruleId,
    institutionKey: null,
  });
  const [lastUsedPassword, setLastUsedPassword] = useState<string | null>(null);
  const [unlockToken, setUnlockToken] = useState<string | null>(null);
  const [rememberedPasswordId, setRememberedPasswordId] = useState<string | null>(null);
  const [rememberNote, setRememberNote] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [saving, setSaving] = useState(false);
  const [approving, setApproving] = useState(false);
  const [matchReview, setMatchReview] = useState<StatementMatchReview>();

  // FI2.6: owner-confirmed account mapping for this statement source.
  const [rememberedMapping, setRememberedMapping] = useState<AccountMapping | null>(null);
  const [rememberMapping, setRememberMapping] = useState(false);
  const [mappingMessage, setMappingMessage] = useState("");
  const [mappingBusy, setMappingBusy] = useState(false);
  const [mappingConflict, setMappingConflict] = useState(false);

  const sourceAvailable = !statement.sourceDeletedAt;
  const importedCount = statement.lines.filter((line) => line.decision === "imported").length;
  const linkedCount = statement.lines.filter((line) => line.linkedExisting).length;
  const approvedCount = importedCount - linkedCount;
  const ignoredCount = statement.lines.filter((line) => line.decision === "ignored").length;
  const locked = importedCount > 0 || !sourceAvailable;
  const persistedLines = statement.lines;
  const institutionKey = facts.institution?.trim() || null;

  useEffect(() => {
    // Re-sync local editable state when the persisted statement changes (callback form).
    void Promise.resolve().then(async () => {
      setFacts(persistedFacts);
      setFactTexts({});
      setConfirmedFields([]);
      const savedAccount =
        persistedLines.find((line) => line.confirmed)?.confirmed?.accountId ?? null;
      setAccountId((previous) => previous ?? savedAccount);
      setLines(persistedLines.map((line) => lineFromStored(line, null)));
      setSelected({});
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [statement]);

  useEffect(() => {
    const source = identity;
    let active = true;
    void Promise.resolve().then(async () => {
      const hasSourceEvidence =
        source?.instrument &&
        hasEvidence({
          institution: source.institution,
          accountType: source.instrument,
          lastFourDigits: source.accountLastFour,
        });
      if (ctx && hasSourceEvidence) {
        try {
          const candidates = await accountMappingsRepository(ctx).findCandidates(
            source.institution,
            source.accountLastFour,
          );
          const valid = candidates.filter(
            (m) =>
              m.accountType === source.instrument &&
              accounts.some((a) => a.id === m.targetAccountId && a.type === source.instrument),
          );
          const [remembered] = valid;
          if (valid.length === 1 && remembered) {
            if (!active) return;
            setRememberedMapping(remembered);
            // Safe account-selection contract: a single remembered mapping alone does not
            // establish uniqueness among compatible accounts. Auto-preselect the remembered
            // target only when its available identity evidence (type + masked last-four
            // digits) is unambiguous; otherwise display it as a suggestion and require
            // explicit account selection.
            if (targetIsUnambiguous(remembered, accounts)) {
              setAccountId((previous) => previous ?? remembered.targetAccountId);
            }
          } else if (active) {
            setRememberedMapping(null);
          }
        } catch {
          // Mapping lookup is advisory; a failure must not block statement review.
        }
      }
    });
    return () => {
      active = false;
    };
  }, [accounts, ctx, identity]);

  const status = statementStatus(statement, {
    unlocked: sessionUnlocked && !passwordRequired && !malformed,
    malformed,
    passwordRequired,
  });

  // --- facts --------------------------------------------------------------
  function factText(key: keyof StatementFactsInput): string {
    if (key in factTexts) return factTexts[key]!;
    const value = facts[key];
    if (value === null || value === undefined) return "";
    if (MONEY_KEYS.has(key)) return minorToText(value as number);
    return String(value);
  }
  function setFact(key: keyof StatementFactsInput, raw: string) {
    const kind = FACT_FIELDS.find((field) => field.key === key)?.kind ?? "text";
    let value: string | number | null;
    if (kind === "text") value = raw.trim() === "" ? null : raw;
    else if (kind === "date") value = raw && isLocalDate(raw) ? raw : null;
    else if (kind === "int") {
      const n = raw.trim() === "" ? null : Number.parseInt(raw, 10);
      value = n === null || Number.isNaN(n) ? null : n;
    } else value = parseMinor(raw);
    if (key === "accountLastFour" && value !== null && !/^\d{4}$/.test(String(value))) value = null;
    setFacts((prev) => ({ ...prev, [key]: value }));
    setFactTexts((prev) => ({ ...prev, [key]: raw }));
    setConfirmedFields((prev) => (prev.includes(key) ? prev : [...prev, key]));
  }

  // --- lines --------------------------------------------------------------
  function patchLine(key: string, patch: Partial<EditableLine>) {
    setLines((prev) => prev.map((line) => (line.key === key ? { ...line, ...patch } : line)));
  }
  function lineAmount(line: EditableLine): number | null {
    return parseAmount(line.amountText);
  }
  function lineReady(line: EditableLine): boolean {
    const amount = lineAmount(line);
    if (amount === null || !isLocalDate(line.localDate)) return false;
    if (!typeAllowedForDirection(line.type, line.isCredit)) return false;
    return true;
  }
  function lineCompleteForSave(line: EditableLine): boolean {
    const resolvedAccount = line.accountId ?? accountId;
    return lineReady(line) && !!resolvedAccount && !!line.categoryId;
  }
  function lineDuplicate(line: EditableLine): boolean {
    const amount = lineAmount(line);
    if (amount === null || !isLocalDate(line.localDate)) return false;
    const resolvedAccountId = line.accountId ?? accountId;
    const item = {
      amountMinor: amount,
      isCredit: line.isCredit,
      localDate: line.localDate,
      description: line.description,
      ...(line.lastFourDigits && /^\d{4}$/.test(line.lastFourDigits)
        ? { lastFourDigits: line.lastFourDigits }
        : {}),
    };
    const scopedTxns = resolvedAccountId
      ? transactions.filter(
          (t) => t.accountId === resolvedAccountId || t.toAccountId === resolvedAccountId,
        )
      : transactions;
    const scopedAccounts = resolvedAccountId
      ? localAccounts.filter((a) => a.id === resolvedAccountId)
      : localAccounts;
    try {
      return isStatementLineMatched(
        item,
        scopedTxns,
        scopedAccounts.length ? scopedAccounts : localAccounts,
      );
    } catch {
      return false;
    }
  }

  // --- backend ------------------------------------------------------------
  async function unlock() {
    setUnlocking(true);
    setUnlockError("");
    setRememberNote("");
    try {
      const result = await client.json(unlockResultSchema, `${STATEMENT_ENDPOINT}/unlock`, {
        id: statement.id,
        ...(password ? { password } : {}),
        accountId,
        ruleId,
        institution: institutionKey,
      });
      if (result.status === "malformed") {
        setMalformed(true);
        setPasswordRequired(false);
        setUnlockError("This PDF could not be read. It may be corrupt or not a text statement.");
        return;
      }
      if (result.status === "password-required") {
        setPasswordRequired(true);
        setUnlockError(password ? "Check the password and try again." : "");
        return;
      }
      if (result.status === "incorrect-password") {
        setPasswordRequired(true);
        setUnlockError("Incorrect password. Check it and try again.");
        return;
      }
      setPasswordRequired(false);
      setMalformed(false);
      setSessionUnlocked(true);
      setUnlockToken(result.unlockToken ?? null);
      setRememberedPasswordId(result.rememberedPasswordId);
      setLastUsedPassword(result.canRemember && password ? password : null);
      setRememberScope({ accountId, ruleId, institutionKey });
      setRemember(false);
      if (result.sectioned) {
        setAwaitingSections(true);
        onChanged();
      } else {
        const parsed = parseStatementDocument(result.text, transactions, localAccounts);
        applyParsed(parsed);
      }
      setUnlockedIdentity(result.sourceIdentity ?? null);
      setPassword("");
    } catch (error) {
      setUnlockError(error instanceof Error ? error.message : "Could not unlock the statement.");
    } finally {
      setUnlocking(false);
    }
  }

  function applyParsed(parsed: {
    facts: StatementFacts;
    fieldProvenance?: Record<string, unknown>;
    lines: ReturnType<typeof lineToInput>[];
    discrepancies: string[];
    rejected: { text: string; reason: string }[];
    matchedCount: number;
  }) {
    const nextFacts = factsToInput(parsed.facts);
    setFacts(nextFacts);
    setFactTexts({});
    if (parsed.fieldProvenance) setProvenance(parsed.fieldProvenance);
    setLines(
      parsed.lines.map((line) => ({
        key: nextKey(),
        amountText: amountTextOf(line.amountMinor),
        isCredit: line.isCredit,
        localDate: line.localDate,
        description: line.description,
        lastFourDigits: line.lastFourDigits ?? "",
        sourceText: line.sourceText,
        sourceLine: line.sourceLine,
        type: defaultTypeForLine(line.isCredit),
        accountId: null,
        categoryId: null,
        paymentMethod: null,
        decision: null,
        transactionId: null,
      })),
    );
    setDiscrepancies(parsed.discrepancies);
    setRejectedCount(parsed.rejected.length);
    setMatchedCount(parsed.matchedCount);
    setIncompleteExtraction(parsed.lines.length === 0);
    setSelected({});
  }

  async function rememberPassword() {
    if (!unlockToken || !lastUsedPassword) return;
    setRememberNote("");
    try {
      const saved = await client.json(
        savedPasswordResultSchema,
        `${STATEMENT_ENDPOINT}/passwords`,
        {
          operation: "save",
          statementId: statement.id,
          unlockToken,
          confirmedUnlocked: true,
          accountId: rememberScope.accountId,
          ruleId: rememberScope.ruleId,
          institutionKey: rememberScope.institutionKey,
          password: lastUsedPassword,
        },
      );
      setRememberNote("Password saved. It is encrypted on the server and never shown again.");
      setRememberedPasswordId(saved.credential.id);
      onSavedPassword(saved.credential);
      setRemember(false);
    } catch (error) {
      setRememberNote(error instanceof Error ? error.message : "Could not save the password.");
    }
  }

  async function replaceSavedPassword() {
    if (!rememberedPasswordId) return;
    setUnlockError("");
    setUnlocking(true);
    try {
      const result = await client.json(unlockResultSchema, `${STATEMENT_ENDPOINT}/unlock`, {
        id: statement.id,
        password,
        accountId: rememberScope.accountId,
        ruleId,
        institution: rememberScope.institutionKey,
      });
      if (result.status !== "unlocked" || !result.unlockToken) {
        setUnlockError("Enter the new password; it must unlock this statement before replacing.");
        return;
      }
      const saved = await client.json(
        savedPasswordResultSchema,
        `${STATEMENT_ENDPOINT}/passwords`,
        {
          operation: "save",
          id: rememberedPasswordId,
          statementId: statement.id,
          unlockToken: result.unlockToken,
          confirmedUnlocked: true,
          accountId: rememberScope.accountId,
          ruleId: rememberScope.ruleId,
          institutionKey: rememberScope.institutionKey,
          password,
        },
      );
      setRememberedPasswordId(saved.credential.id);
      onSavedPassword(saved.credential);
      setRememberNote("Saved password replaced.");
      setPassword("");
    } catch (error) {
      setUnlockError(error instanceof Error ? error.message : "Could not replace the password.");
    } finally {
      setUnlocking(false);
    }
  }

  async function removeSavedPassword(id: string) {
    try {
      await client.json(z.unknown(), `${STATEMENT_ENDPOINT}/passwords`, {
        operation: "delete",
        id,
      });
      onRemoveSavedPassword(id);
      if (rememberedPasswordId === id) setRememberedPasswordId(null);
      setRememberNote("Saved password removed.");
    } catch (error) {
      onError(error instanceof Error ? error.message : "Could not remove the saved password.");
    }
  }

  function buildDraftLine(line: EditableLine): StatementDraft | null {
    const amount = lineAmount(line);
    if (amount === null || !isLocalDate(line.localDate)) return null;
    const resolvedAccount = line.accountId ?? accountId;
    if (!resolvedAccount || !line.categoryId) return null;
    if (!typeAllowedForDirection(line.type, line.isCredit)) return null;
    return {
      amountMinor: amount,
      isCredit: line.isCredit,
      localDate: line.localDate,
      description: line.description.slice(0, 500),
      ...(line.lastFourDigits && /^\d{4}$/.test(line.lastFourDigits)
        ? { lastFourDigits: line.lastFourDigits }
        : {}),
      ...(line.sourceText ? { sourceText: line.sourceText.slice(0, 5000) } : {}),
      ...(line.sourceLine ? { sourceLine: line.sourceLine } : {}),
      type: line.type,
      accountId: resolvedAccount,
      categoryId: line.categoryId,
      paymentMethod: line.paymentMethod,
    };
  }

  async function saveCorrections() {
    if (!canSave) return;
    setSaving(true);
    setUnlockError("");
    try {
      const drafts = pending.flatMap((line) => {
        const draft = buildDraftLine(line);
        return draft ? [{ ...draft, sourceLineId: line.sourceLineId }] : [];
      });
      await client.json(z.unknown(), `${STATEMENT_ENDPOINT}/decide`, {
        operation: "save",
        id: statement.id,
        revision: statement.revision,
        facts: { ...facts },
        fieldProvenance: provenance,
        confirmedFields,
        lines: drafts,
      });
      onChanged();
      await persistRememberedMapping();
    } catch (error) {
      onError(error instanceof Error ? error.message : "Could not save statement corrections.");
    } finally {
      setSaving(false);
    }
  }

  async function runApproval(
    ids: string[],
    duplicateDecisions?: Record<string, DuplicateDecision>,
  ) {
    if (!ids.length) return;
    if (!(await guardApproval())) return;
    setApproving(true);
    setMatchReview(undefined);
    try {
      const result = await client.json(approveResultSchema, `${STATEMENT_ENDPOINT}/decide`, {
        operation: "approve",
        id: statement.id,
        revision: statement.revision,
        selected: ids,
        duplicateDecisions,
      });
      onOutcomes(result.outcomes);
      if (result.outcomes.some((outcome) => outcome.status === "imported"))
        window.dispatchEvent(new Event(workspaceSyncRequestedEvent));
      onChanged();
      await persistRememberedMapping();
    } catch (error) {
      onError(error instanceof Error ? error.message : "Could not approve.");
    } finally {
      setApproving(false);
    }
  }

  /** FI2.6: persist an explicitly confirmed account mapping (never automatic). */
  async function persistRememberedMapping(): Promise<void> {
    if (!ctx || !rememberMapping || !accountId) return;
    const source = mappingSource;
    if (!source || !hasEvidence(source)) return;
    setMappingBusy(true);
    setMappingMessage("");
    setMappingConflict(false);
    try {
      const key = sourceKey(source);
      const existing = await accountMappingsRepository(ctx).findBySource(key);
      if (existing && existing.targetAccountId !== accountId) {
        // An established mapping conflicts: require explicit correction, never silent overwrite.
        setMappingConflict(true);
        setMappingMessage(
          `A different account is already remembered for this source. Confirm the change to replace it.`,
        );
        return;
      }
      const result = await accountMappingsRepository(ctx).confirm(source, accountId, ctx.now());
      if (result.ok) {
        setRememberedMapping(result.value);
        setMappingMessage("Account mapping remembered.");
      } else {
        setMappingMessage(result.error.message);
      }
    } catch {
      setMappingMessage("Could not remember the account mapping.");
    } finally {
      setMappingBusy(false);
    }
  }

  /** Explicitly replace a conflicting remembered mapping (user-initiated correction). */
  async function replaceRememberedMapping(): Promise<void> {
    if (!ctx || !rememberMapping || !accountId) return;
    const source = mappingSource;
    if (!source || !hasEvidence(source)) return;
    setMappingBusy(true);
    setMappingMessage("");
    setMappingConflict(false);
    try {
      const result = await accountMappingsRepository(ctx).correct(source, accountId, ctx.now());
      if (result.ok) {
        setRememberedMapping(result.value);
        setMappingMessage("Account mapping updated.");
      } else {
        setMappingMessage(result.error.message);
      }
    } catch {
      setMappingMessage("Could not update the account mapping.");
    } finally {
      setMappingBusy(false);
    }
  }

  async function reviewLineMatches(lineId: string, approveIfNoMatches: boolean) {
    setApproving(true);
    setMatchReview(undefined);
    try {
      const result = await client.json(statementMatchesSchema, `${STATEMENT_ENDPOINT}/decide`, {
        operation: "matches",
        id: statement.id,
        revision: statement.revision,
        lineId,
      });
      if (!result.duplicateToken && approveIfNoMatches) await runApproval([lineId]);
      else setMatchReview({ ...result, lineId, revision: statement.revision });
    } catch (error) {
      onError(error instanceof Error ? error.message : "Could not load ledger matches.");
    } finally {
      setApproving(false);
    }
  }

  async function ignoreLine(lineId: string) {
    try {
      await client.json(z.unknown(), `${STATEMENT_ENDPOINT}/decide`, {
        operation: "ignore",
        id: statement.id,
        revision: statement.revision,
        selected: [lineId],
      });
      onChanged();
    } catch (error) {
      onError(error instanceof Error ? error.message : "Could not ignore this line.");
    }
  }

  async function deleteSource() {
    try {
      await client.json(z.unknown(), `${STATEMENT_ENDPOINT}/decide`, {
        operation: "delete-source",
        id: statement.id,
      });
      setConfirmDelete(false);
      onChanged();
    } catch (error) {
      onError(error instanceof Error ? error.message : "Could not remove the source.");
    }
  }

  // A persisted line is selectable for approval only if fully saved + not reviewed + not specialized.
  function draftComplete(confirmed: StoredStatementLine["confirmed"]): boolean {
    if (!confirmed) return false;
    return (
      typeof confirmed.amountMinor === "number" &&
      confirmed.amountMinor > 0 &&
      isLocalDate(confirmed.localDate) &&
      !!confirmed.accountId &&
      !!confirmed.categoryId &&
      typeAllowedForDirection(confirmed.type, confirmed.isCredit) &&
      !requiresSpecializedWorkflow(confirmed.description ?? "")
    );
  }
  function persistedDuplicate(line: StoredStatementLine): boolean {
    const draft = line.confirmed ?? line.extracted;
    const amount = typeof draft.amountMinor === "number" ? draft.amountMinor : null;
    if (amount === null || !isLocalDate(draft.localDate ?? "")) return false;
    const resolvedAccountId = line.confirmed?.accountId ?? accountId;
    const item = {
      amountMinor: amount,
      isCredit: draft.isCredit,
      localDate: draft.localDate!,
      description: draft.description ?? "",
      ...(draft.lastFourDigits && /^\d{4}$/.test(draft.lastFourDigits)
        ? { lastFourDigits: draft.lastFourDigits }
        : {}),
    };
    const scopedTxns = resolvedAccountId
      ? transactions.filter(
          (t) => t.accountId === resolvedAccountId || t.toAccountId === resolvedAccountId,
        )
      : transactions;
    const scopedAccounts = resolvedAccountId
      ? localAccounts.filter((a) => a.id === resolvedAccountId)
      : localAccounts;
    try {
      return isStatementLineMatched(
        item,
        scopedTxns,
        scopedAccounts.length ? scopedAccounts : localAccounts,
      );
    } catch {
      return false;
    }
  }

  const pending = lines.filter(
    (line) => line.decision !== "imported" && line.decision !== "ignored",
  );
  const incompletePending = pending.filter((line) => !lineCompleteForSave(line)).length;
  const canSave = !locked && ignoredCount === 0 && incompletePending === 0;
  const selectable = persistedLines.filter(
    (line) => !line.decision && draftComplete(line.confirmed),
  );
  const bulkIds = selectable.filter((line) => selected[line.id]).map((line) => line.id);
  const legacyReview = !statement.sectionReview && !awaitingSections;
  const editing = !locked && legacyReview;

  return (
    <li className="space-y-3 p-3 sm:p-4">
      {/* Header: processing status, institution, account id, period */}
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="font-medium break-words">
            {statement.sourceName || "(Unnamed statement)"}
          </h3>
          <p className="text-sm break-words text-muted-foreground">
            {facts.institution ?? persistedFacts.institution ?? UNKNOWN_LABEL}
            {" · "}
            {accountLabel(accounts, accountId)}
          </p>
          <p className="text-sm text-muted-foreground">
            Period: {fmtDate(facts.periodStart ?? persistedFacts.periodStart) ?? UNKNOWN_LABEL}
            {" – "}
            {fmtDate(facts.periodEnd ?? persistedFacts.periodEnd) ?? UNKNOWN_LABEL}
          </p>
        </div>
        <span className="rounded-full border px-2 py-0.5 text-xs font-medium">
          {STATEMENT_STATUS_LABEL[status]}
        </span>
      </div>

      <p className="text-xs text-muted-foreground">
        Account identifier:{" "}
        {(facts.accountLastFour ?? persistedFacts.accountLastFour)
          ? `•••• ${facts.accountLastFour ?? persistedFacts.accountLastFour}`
          : UNKNOWN_LABEL}
        {" · "}Source {sourceAvailable ? "available" : "removed"}
        {` · ${persistedLines.length} line${persistedLines.length === 1 ? "" : "s"}`}
        {approvedCount > 0 && ` · ${approvedCount} approved`}
        {linkedCount > 0 && ` · ${linkedCount} linked to existing transactions`}
        {ignoredCount > 0 && ` · ${ignoredCount} ignored`}
      </p>

      {/* Unlock + password */}
      {sourceAvailable &&
        ((!statement.sectionReview && !awaitingSections && !locked) ||
          (unlockToken &&
            lastUsedPassword &&
            (rememberScope.accountId || rememberScope.institutionKey || rememberScope.ruleId)) ||
          rememberedPasswordId ||
          unlockError ||
          rememberNote) && (
          <div className="space-y-2 rounded-md border p-3">
            {!statement.sectionReview && !awaitingSections && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy || unlocking}
                onClick={() => void unlock()}
              >
                {unlocking ? "Working…" : statement.metadata ? "Re-read source" : "Read statement"}
              </Button>
            )}
            {passwordRequired && (
              <div className="space-y-2">
                <label className="block">
                  PDF password
                  <input
                    className={`${inputClass} mt-1`}
                    type="password"
                    autoComplete="off"
                    value={password}
                    disabled={busy || unlocking}
                    onChange={(event) => setPassword(event.target.value)}
                  />
                </label>
                <Button
                  type="button"
                  size="sm"
                  disabled={busy || unlocking || !password}
                  onClick={() => void unlock()}
                >
                  Unlock
                </Button>
              </div>
            )}
            {unlockError && (
              <p role="alert" className="text-sm text-destructive">
                {unlockError}
              </p>
            )}

            {unlockToken &&
              lastUsedPassword &&
              (rememberScope.accountId || rememberScope.institutionKey || rememberScope.ruleId) && (
                <div className="space-y-2 rounded-md bg-muted p-2 text-sm">
                  <label className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={remember}
                      disabled={busy}
                      onChange={(event) => setRemember(event.target.checked)}
                    />
                    Remember this password for matching statements (optional)
                  </label>
                  {remember && (
                    <div className="grid gap-2 sm:grid-cols-2">
                      <p className="self-end text-xs text-muted-foreground">
                        Scope: {scopeLabel(rememberScope, accounts)}
                      </p>
                      <Button
                        type="button"
                        size="sm"
                        disabled={busy}
                        onClick={() => void rememberPassword()}
                      >
                        Save password
                      </Button>
                    </div>
                  )}
                </div>
              )}
            {rememberNote && (
              <p role="status" className="text-sm">
                {rememberNote}
              </p>
            )}

            {rememberedPasswordId && sourceAvailable && (
              <div className="space-y-2 rounded-md bg-muted p-2 text-sm">
                <p>
                  Unlocked with a saved password.{" "}
                  <DeleteButton
                    label="Remove saved password"
                    disabled={busy}
                    onClick={() => void removeSavedPassword(rememberedPasswordId)}
                  />
                </p>
                <details>
                  <summary className="cursor-pointer underline">Replace saved password</summary>
                  <div className="mt-2 space-y-2">
                    <label className="block">
                      New password
                      <input
                        className={`${inputClass} mt-1`}
                        type="password"
                        autoComplete="off"
                        value={password}
                        onChange={(event) => setPassword(event.target.value)}
                      />
                    </label>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={busy || unlocking || !password}
                      onClick={() => void replaceSavedPassword()}
                    >
                      Replace
                    </Button>
                  </div>
                </details>
              </div>
            )}
          </div>
        )}

      {malformed && sourceAvailable && (
        <p role="alert" className="text-sm text-destructive">
          Malformed or unreadable PDF. No fields were extracted. You can remove the source or keep
          it for manual review.
        </p>
      )}

      {statement.sectionReview ? (
        <div className="space-y-3">
          {statement.sectionReview.warnings.map((warning) => (
            <p key={warning} role="status" className="text-sm">
              {warning}
            </p>
          ))}
          {statement.sectionReview.sections.map((section, index, sections) => (
            <AccountSectionReview
              key={section.sectionId + section.revision}
              section={section}
              identityCollision={sections.some(
                (other) =>
                  other !== section &&
                  other.instrument === section.instrument &&
                  other.institution?.toLowerCase() === section.institution?.toLowerCase() &&
                  other.accountLastFour === section.accountLastFour,
              )}
              index={index}
              statementId={statement.id}
              lines={statement.lines.filter((line) => line.sectionId === section.sectionId)}
              accounts={accounts}
              categories={categories}
              ctx={ctx}
              client={client}
              disabled={busy || !sourceAvailable}
              guardApproval={guardApproval}
              onChanged={onChanged}
              onOutcomes={onOutcomes}
            />
          ))}
          {statement.lines.some((line) => !line.sectionId && !line.decision) && (
            <details className="rounded-md border p-3 text-sm">
              <summary>Unresolved rows without an account section</summary>
              <ul className="mt-2 space-y-1">
                {statement.lines
                  .filter((line) => !line.sectionId && !line.decision)
                  .map((line) => (
                    <li key={line.id}>
                      {line.extracted.localDate} · {line.extracted.description} ·{" "}
                      {moneyOrNull(line.extracted.amountMinor)}
                    </li>
                  ))}
              </ul>
            </details>
          )}
        </div>
      ) : awaitingSections ? (
        <p role="status" className="text-sm">
          Loading account sections…
        </p>
      ) : null}

      {legacyReview &&
        (incompleteExtraction || (statement.metadata && persistedLines.length === 0)) &&
        !locked && (
          <p role="status" className="text-sm">
            No transaction lines were extracted. Unsupported or scanned layouts need manual review;
            nothing is fabricated.
            {rejectedCount > 0 &&
              ` ${rejectedCount} source line${rejectedCount === 1 ? "" : "s"} could not be read.`}
          </p>
        )}

      {legacyReview && discrepancies.length > 0 && (
        <div role="alert" className="space-y-1 rounded-md border border-amber-500/50 p-2 text-sm">
          <p className="font-medium">Reconciliation discrepancies</p>
          <ul className="list-inside list-disc">
            {discrepancies.map((d, i) => (
              <li key={i}>{d}</li>
            ))}
          </ul>
          <p className="text-xs text-muted-foreground">
            Statement totals are reconciliation evidence only; no adjustment is created. (
            {matchedCount} line
            {matchedCount === 1 ? "" : "s"} already match your ledger.)
          </p>
        </div>
      )}

      {/* Statement summary */}
      {legacyReview && (
        <details className="rounded-md border p-2" open={!statement.metadata}>
          <summary className="cursor-pointer font-medium">Statement summary</summary>
          <dl className="mt-2 grid gap-x-4 gap-y-2 text-sm sm:grid-cols-2">
            <SummaryItem label="Institution" value={facts.institution} />
            <SummaryItem
              label="Account identifier"
              value={facts.accountLastFour ? `•••• ${facts.accountLastFour}` : null}
            />
            <SummaryItem label="Statement date" value={facts.statementDate} />
            <SummaryItem
              label="Statement period"
              value={
                facts.periodStart || facts.periodEnd
                  ? `${fmtDate(facts.periodStart) ?? UNKNOWN_LABEL} – ${fmtDate(facts.periodEnd) ?? UNKNOWN_LABEL}`
                  : null
              }
            />
            <SummaryItem label="Opening balance" value={moneyOrNull(facts.openingBalance)} />
            <SummaryItem label="Closing balance" value={moneyOrNull(facts.closingBalance)} />
            <SummaryItem label="Total due" value={moneyOrNull(facts.totalDue)} />
            <SummaryItem label="Minimum due" value={moneyOrNull(facts.minimumDue)} />
            <SummaryItem label="Due date" value={facts.dueDate} />
            <SummaryItem label="Credit limit" value={moneyOrNull(facts.creditLimit)} />
            <SummaryItem label="Available credit" value={moneyOrNull(facts.availableCredit)} />
            <SummaryItem
              label="Reward points"
              value={facts.rewardPoints === null ? null : String(facts.rewardPoints)}
            />
            <SummaryItem label="EMI summary" value={facts.emiSummary} />
            <SummaryItem label="Currency" value={facts.currency} />
          </dl>
        </details>
      )}

      {/* Correct extracted fields */}
      {editing && (
        <details className="rounded-md border p-2">
          <summary className="cursor-pointer font-medium">Correct extracted fields</summary>
          <div className="mt-2 grid gap-3 sm:grid-cols-2">
            {FACT_FIELDS.map((field) => (
              <div key={field.key} className="min-w-0">
                <label className="block">
                  {field.label}
                  {field.kind === "date" ? (
                    <input
                      className={`${inputClass} mt-1`}
                      type="date"
                      value={factText(field.key)}
                      onChange={(event) => setFact(field.key, event.target.value)}
                    />
                  ) : (
                    <input
                      className={`${inputClass} mt-1`}
                      inputMode={
                        field.kind === "money" || field.kind === "int" ? "decimal" : "text"
                      }
                      maxLength={field.key === "accountLastFour" ? 4 : undefined}
                      value={factText(field.key)}
                      placeholder={UNKNOWN_LABEL}
                      onChange={(event) => setFact(field.key, event.target.value)}
                    />
                  )}
                </label>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {facts[field.key] === null || facts[field.key] === undefined
                    ? `${UNKNOWN_LABEL} · `
                    : ""}
                  Correction is kept with the statement.
                </p>
              </div>
            ))}
          </div>
        </details>
      )}

      {/* Account mapping */}
      {editing && (
        <div>
          {rememberedMapping && (
            <p className="text-sm text-muted-foreground">
              Remembered account:{" "}
              <span className="font-medium">
                {accountLabel(accounts, rememberedMapping.targetAccountId)}
              </span>{" "}
              for{" "}
              {rememberedMapping.institution
                ? rememberedMapping.lastFourDigits
                  ? `•••• ${rememberedMapping.lastFourDigits}`
                  : rememberedMapping.institution
                : UNKNOWN_LABEL}
              .{" "}
              {accounts.some((a) => a.id === rememberedMapping.targetAccountId)
                ? ""
                : "This remembered account is no longer available; please select below."}
            </p>
          )}
          <Choice
            title="Account for this statement"
            value={accountId ?? ""}
            change={(value) => {
              const next = value || null;
              setAccountId(next);
              // Explicitly overriding the remembered account clears the remembered mapping;
              // it can be re-confirmed with the checkbox below.
              if (
                rememberedMapping &&
                next !== null &&
                next !== rememberedMapping.targetAccountId
              ) {
                setRememberedMapping(null);
                setRememberMapping(false);
              }
            }}
            disabled={busy}
          >
            {accounts.map((account) => (
              <option key={account.id} value={account.id}>
                {account.name} ({account.type === "creditCard" ? "card" : "bank"}
                {account.lastFourDigits ? ` •••• ${account.lastFourDigits}` : ""})
              </option>
            ))}
          </Choice>
          {ctx && mappingSource && hasEvidence(mappingSource) && (
            <label className="mt-2 flex items-center gap-2">
              <input
                type="checkbox"
                checked={rememberMapping}
                disabled={busy || !accountId}
                onChange={(event) => setRememberMapping(event.target.checked)}
              />
              Remember this account mapping for future statements from this source
            </label>
          )}
          {mappingMessage && (
            <p
              className={
                mappingMessage.startsWith("Error") || mappingMessage.startsWith("This")
                  ? "text-sm text-destructive"
                  : "text-sm text-muted-foreground"
              }
            >
              {mappingMessage}
            </p>
          )}
          {mappingConflict && accountId && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={mappingBusy || busy}
              onClick={() => void replaceRememberedMapping()}
            >
              {mappingBusy ? "Updating…" : "Replace remembered mapping"}
            </Button>
          )}
          {!accounts.length && (
            <p className="text-sm text-muted-foreground">
              No bank or card accounts.{" "}
              <Link className="underline" href="/accounts/">
                Add an account
              </Link>{" "}
              before approving.
            </p>
          )}
        </div>
      )}

      {/* Transaction review */}
      {legacyReview && (
        <LineEditor
          lines={lines}
          persisted={persistedLines}
          editing={editing}
          accounts={accounts}
          categories={categories}
          accountId={accountId}
          busy={busy || approving}
          selected={selected}
          selectableIds={selectable.map((line) => line.id)}
          duplicateCheck={lineDuplicate}
          persistedDuplicate={persistedDuplicate}
          completeCheck={lineCompleteForSave}
          patchLine={patchLine}
          onToggle={(id) => setSelected((prev) => ({ ...prev, [id]: !prev[id] }))}
          matchReview={matchReview?.revision === statement.revision ? matchReview : undefined}
          onReviewMatches={(id, approveIfNoMatches) =>
            void reviewLineMatches(id, approveIfNoMatches)
          }
          onApprove={(id, decision) =>
            void runApproval([id], decision ? { [id]: decision } : undefined)
          }
          onIgnore={(id) => void ignoreLine(id)}
        />
      )}

      {/* Save + bulk approval */}
      {legacyReview && (
        <div className="flex flex-wrap gap-2">
          {editing && sourceAvailable && canSave && (
            <Button
              type="button"
              size="sm"
              disabled={busy || saving}
              onClick={() => void saveCorrections()}
            >
              {saving
                ? "Saving…"
                : persistedLines.length
                  ? "Save corrections"
                  : "Save extracted fields"}
            </Button>
          )}
          {bulkIds.length > 0 && (
            <Button
              type="button"
              size="sm"
              disabled={busy || approving}
              onClick={() => void runApproval(bulkIds)}
            >
              {approving ? "Approving…" : `Approve selected (${bulkIds.length})`}
            </Button>
          )}
        </div>
      )}

      {!sourceAvailable && importedCount > 0 && (
        <RestoreImportSource
          client={client}
          endpoint={STATEMENT_ENDPOINT}
          id={statement.id}
          busy={busy}
          onRestored={onChanged}
          onError={onError}
        />
      )}
      {/* Source deletion */}
      {sourceAvailable && (
        <div className="border-t pt-3">
          {!confirmDelete ? (
            <DeleteButton
              label="Remove source"
              disabled={busy}
              onClick={() => setConfirmDelete(true)}
            />
          ) : (
            <div
              role="alertdialog"
              aria-label="Confirm source removal"
              className="space-y-2 rounded-md border p-3 text-sm"
            >
              <p className="font-medium">Remove this statement source?</p>
              <p>
                This removes the PDF and verbatim excerpts from the review. A shared attachment
                stays until its final active reference is removed.
              </p>
              <p className="font-medium">
                Approved ledger transactions, review decisions, source fingerprints and links
                remain. Saved passwords stay until separately deleted.
              </p>
              <p className="text-xs text-muted-foreground">
                Cloud sync journals and any provider backups have separate retention and are not
                erased by this action.
              </p>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="destructive"
                  disabled={busy}
                  onClick={() => void deleteSource()}
                >
                  Remove source, keep ledger transactions
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => setConfirmDelete(false)}
                >
                  Cancel
                </Button>
              </div>
            </div>
          )}
        </div>
      )}
    </li>
  );
}

function AccountSectionReview({
  section,
  identityCollision,
  index,
  statementId,
  lines,
  accounts,
  categories,
  ctx,
  client,
  disabled,
  guardApproval,
  onChanged,
  onOutcomes,
}: {
  section: StatementSectionReview;
  identityCollision: boolean;
  index: number;
  statementId: string;
  lines: StoredStatementLine[];
  accounts: AccountOption[];
  categories: CategoryOption[];
  ctx: RepoContext | null;
  client: FinancialImportsClient;
  disabled: boolean;
  guardApproval: () => Promise<boolean>;
  onChanged: () => void;
  onOutcomes: (outcomes: StatementOutcome[]) => void;
}) {
  const [target, setTarget] = useState(section.targetAccountId ?? "");
  const [savedMapping, setSavedMapping] = useState<AccountMapping>();
  const [remember, setRemember] = useState(false);
  const [working, setWorking] = useState(false);
  const [message, setMessage] = useState("");
  const [failure, setFailure] = useState("");
  const [drafts, setDrafts] = useState<
    Record<string, Pick<StatementDraft, "type" | "categoryId" | "paymentMethod">>
  >({});
  const [matches, setMatches] = useState<StatementMatchReview>();
  const [decisions, setDecisions] = useState<Record<string, DuplicateDecision>>({});
  const [reconciliation, setReconciliation] = useState<StatementReconciliation | null>(null);
  const [reconciling, setReconciling] = useState(false);
  const { institution, instrument, accountLastFour } = section;
  const canRemember = Boolean(instrument && !identityCollision && institution && accountLastFour);
  const editable = section.state === "pending" || section.state === "failed";
  const pending = lines.filter((line) => !line.decision);
  const compatible = accounts.filter((account) => !instrument || account.type === instrument);
  const account = compatible.find((item) => item.id === target);
  const savedTarget = target && target === section.targetAccountId && account;
  const inactive = disabled || working;

  useEffect(() => {
    if (!ctx || !canRemember || !editable) return;
    let current = true;
    void accountMappingsRepository(ctx)
      .findCandidates(institution, accountLastFour)
      .then((mappings) => {
        if (!current) return;
        const mapping = mappings.find(
          (item) =>
            item.accountType === instrument &&
            accounts.some(
              (candidate) => candidate.id === item.targetAccountId && candidate.type === instrument,
            ),
        );
        setSavedMapping(mapping);
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [ctx, canRemember, institution, instrument, accountLastFour, accounts, editable]);

  // Reconcile when the section's account, period or closing balance changes.
  useEffect(() => {
    if (!section.targetAccountId || section.periodEnd === null || section.closingBalance === null)
      return;
    void client
      .json(statementReconciliationSchema, "/statements/reconcile", {
        statementId,
        sectionId: section.sectionId,
      })
      .then((result) => {
        setReconciling(true);
        setReconciliation(result);
        setReconciling(false);
      })
      .catch(() => {
        setReconciliation(null);
        setReconciling(false);
      });
  }, [
    client,
    statementId,
    section.sectionId,
    section.targetAccountId,
    section.periodEnd,
    section.closingBalance,
  ]);

  function draftFor(line: StoredStatementLine) {
    return (
      drafts[line.id] ?? {
        type: line.confirmed?.type ?? defaultTypeForLine(line.extracted.isCredit),
        categoryId: line.confirmed?.categoryId ?? "",
        paymentMethod: line.confirmed?.paymentMethod ?? null,
      }
    );
  }

  const reviewKey = {
    id: statementId,
    sectionId: section.sectionId,
    revision: section.revision,
    targetAccountId: target,
  };

  async function act(action: () => Promise<void>) {
    setWorking(true);
    setFailure("");
    try {
      await action();
    } catch (error) {
      setFailure(
        error instanceof Error ? error.message : "Could not update this statement section.",
      );
    } finally {
      setWorking(false);
    }
  }

  async function save() {
    await client.json(z.unknown(), `${STATEMENT_ENDPOINT}/decide`, {
      ...reviewKey,
      operation: "section-save",
      rows: pending
        .filter(
          (line) =>
            !requiresSpecializedWorkflow(line.extracted.description) && draftFor(line).categoryId,
        )
        .map((line) => ({ lineId: line.id, ...draftFor(line) })),
    });
    onChanged();
  }

  async function rememberTarget(correct: boolean) {
    if (!ctx || !instrument || !canRemember || !savedTarget) return;
    const source = { institution, accountType: instrument, lastFourDigits: accountLastFour };
    const repo = accountMappingsRepository(ctx);
    const result = await (correct
      ? repo.correct(source, target, ctx.now())
      : repo.confirm(source, target, ctx.now()));
    if (result.ok) {
      setSavedMapping(result.value);
      setRemember(false);
      setMessage("Account mapping remembered.");
    } else setFailure(result.error.message);
  }

  return (
    <section
      className="space-y-3 rounded-md border p-3"
      aria-label={`Account section ${index + 1}`}
    >
      <h4 className="font-medium">
        {institution ?? "Unknown institution"} ·{" "}
        {instrument === "bank"
          ? "Bank account"
          : instrument === "creditCard"
            ? "Credit card"
            : "Unknown instrument"}
        {accountLastFour && ` •••• ${accountLastFour}`}
      </h4>
      <p className="text-sm capitalize">{section.state}</p>
      {(failure || section.failure) && (
        <p role="alert" className="text-sm text-destructive">
          {failure || section.failure}
        </p>
      )}
      <dl className="grid gap-2 text-sm sm:grid-cols-3">
        <SummaryItem
          label="Period"
          value={
            section.periodStart && section.periodEnd
              ? `${fmtDate(section.periodStart)} – ${fmtDate(section.periodEnd)}`
              : null
          }
        />
        <SummaryItem label="Opening balance" value={moneyOrNull(section.openingBalance)} />
        <SummaryItem label="Closing balance" value={moneyOrNull(section.closingBalance)} />
      </dl>
      {reconciliation && (
        <details className="rounded-md border p-2 text-sm">
          <summary className="cursor-pointer font-medium">
            Statement-to-ledger reconciliation
          </summary>
          <dl className="mt-2 grid gap-2 sm:grid-cols-2">
            <SummaryItem
              label="Reported closing"
              value={moneyOrNull(reconciliation.reportedClosing)}
            />
            <SummaryItem
              label="Ledger at period end"
              value={moneyOrNull(reconciliation.ledgerBalanceAtPeriodEnd)}
            />
            <SummaryItem label="Difference" value={moneyOrNull(reconciliation.difference)} />
          </dl>
          <p className="mt-1 text-xs">
            <span
              className={
                reconciliation.status === "balanced"
                  ? "text-emerald-700"
                  : reconciliation.status === "balanceAgreed"
                    ? "text-blue-700"
                    : reconciliation.status === "unbalanced"
                      ? "text-amber-700"
                      : "text-muted-foreground"
              }
            >
              {reconciliation.status === "balanced"
                ? "Balanced"
                : reconciliation.status === "balanceAgreed"
                  ? "Balance agreed"
                  : reconciliation.status === "unbalanced"
                    ? "Unbalanced"
                    : reconciliation.status === "incomplete"
                      ? "Incomplete — missing evidence"
                      : "Unavailable"}
            </span>
            {reconciliation.reason && (
              <span className="mt-0.5 block text-muted-foreground">{reconciliation.reason}</span>
            )}
          </p>
          {reconciling && <p className="mt-1 text-xs text-muted-foreground">Recalculating…</p>}
        </details>
      )}
      {!reconciliation &&
        !reconciling &&
        section.targetAccountId &&
        section.periodEnd !== null &&
        section.closingBalance !== null && (
          <p className="text-xs text-muted-foreground">
            Reconcile this section against the historical ledger at period end.
          </p>
        )}
      {section.warnings.map((warning) => (
        <p key={warning} className="text-xs text-muted-foreground">
          {warning}
        </p>
      ))}
      {identityCollision && (
        <p className="text-sm">
          Another section shares this masked identity. Select each target explicitly.
        </p>
      )}
      {editable ? (
        <>
          <Choice
            title="Target account"
            value={target}
            disabled={inactive}
            change={(value) => {
              setTarget(value);
              setMatches(undefined);
              setDecisions({});
              setRemember(false);
            }}
          >
            {compatible.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
                {item.lastFourDigits && ` •••• ${item.lastFourDigits}`}
              </option>
            ))}
          </Choice>
          {savedMapping && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={inactive}
              onClick={() => {
                setTarget(savedMapping.targetAccountId);
                setMatches(undefined);
                setDecisions({});
              }}
            >
              Use remembered account ({accountLabel(accounts, savedMapping.targetAccountId)})
            </Button>
          )}
          {canRemember && ctx && savedTarget && (
            <div className="space-y-2">
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={remember}
                  disabled={inactive}
                  onChange={(event) => setRemember(event.target.checked)}
                />
                Remember this account for future statements
              </label>
              {remember && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={inactive}
                  onClick={() =>
                    void act(() =>
                      rememberTarget(
                        Boolean(savedMapping && savedMapping.targetAccountId !== target),
                      ),
                    )
                  }
                >
                  {savedMapping && savedMapping.targetAccountId !== target
                    ? "Replace remembered mapping"
                    : "Save account mapping"}
                </Button>
              )}
            </div>
          )}
          {message && (
            <p role="status" className="text-sm">
              {message}
            </p>
          )}
        </>
      ) : (
        section.targetAccountId && (
          <p className="text-sm">
            Target account · {accountLabel(accounts, section.targetAccountId)}
          </p>
        )
      )}
      <ul className="space-y-2">
        {lines.map((line) => {
          const draft = draftFor(line);
          const evidence = line.extracted;
          const specialized = requiresSpecializedWorkflow(evidence.description);
          function change(patch: Partial<typeof draft>) {
            setDrafts((previous) => ({ ...previous, [line.id]: { ...draft, ...patch } }));
          }
          return (
            <li className="space-y-2 rounded-md border p-2 text-sm" key={line.id}>
              <p>
                {fmtDate(evidence.localDate)} · {evidence.description} ·{" "}
                {moneyOrNull(evidence.amountMinor)} {evidence.isCredit ? "CR" : "DR"}
              </p>
              {line.decision === "imported" && (
                <p>{line.linkedExisting ? "Linked to existing transaction" : "Approved"}</p>
              )}
              {line.decision === "ignored" && <p>Ignored</p>}
              {editable && !line.decision && (
                <>
                  {specialized ? (
                    <p>Review this row in its specialized transaction workflow.</p>
                  ) : (
                    <div className="grid gap-2 sm:grid-cols-3">
                      <Choice
                        title="Category"
                        value={draft.categoryId}
                        disabled={inactive}
                        change={(categoryId) => change({ categoryId })}
                      >
                        {categories.map((item) => (
                          <option key={item.id} value={item.id}>
                            {item.name}
                          </option>
                        ))}
                      </Choice>
                      <Choice
                        title="Transaction type"
                        value={draft.type}
                        disabled={inactive}
                        change={(type) => change({ type: type as StatementLineType })}
                      >
                        {statementLineTypes
                          .filter((type) => typeAllowedForDirection(type, evidence.isCredit))
                          .map((type) => (
                            <option key={type} value={type}>
                              {TYPE_LABEL[type]}
                            </option>
                          ))}
                      </Choice>
                      <Choice
                        title="Payment method"
                        value={draft.paymentMethod ?? ""}
                        disabled={inactive}
                        change={(paymentMethod) =>
                          change({ paymentMethod: (paymentMethod || null) as PaymentMethod | null })
                        }
                      >
                        {account?.methods.map((method) => (
                          <option key={method} value={method}>
                            {PAYMENT_METHOD_LABEL[method]}
                          </option>
                        ))}
                      </Choice>
                    </div>
                  )}
                  <div className="flex flex-wrap gap-2">
                    {savedTarget && line.confirmed && !drafts[line.id] && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={inactive}
                        onClick={() =>
                          void act(async () => {
                            const result = await client.json(
                              statementMatchesSchema,
                              `${STATEMENT_ENDPOINT}/decide`,
                              {
                                ...reviewKey,
                                operation: "section-matches",
                                lineId: line.id,
                              },
                            );
                            setMatches({ ...result, lineId: line.id, revision: section.revision });
                          })
                        }
                      >
                        Review ledger matches
                      </Button>
                    )}
                    {savedTarget && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={inactive}
                        onClick={() =>
                          void act(async () => {
                            await client.json(z.unknown(), `${STATEMENT_ENDPOINT}/decide`, {
                              ...reviewKey,
                              operation: "section-ignore",
                              selected: [line.id],
                            });
                            onChanged();
                          })
                        }
                      >
                        Ignore row
                      </Button>
                    )}
                  </div>
                  {matches?.lineId === line.id && (
                    <div className="space-y-1">
                      <p>
                        {matches.duplicateToken
                          ? "Possible matching ledger transactions"
                          : "No ledger matches"}
                      </p>
                      {matches.duplicateToken && (
                        <>
                          {matches.matches.map((match) => (
                            <div key={match.id} className="flex items-center gap-2">
                              <span>
                                {match.localDate} · {match.name}
                              </span>
                              {match.linkable && (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  disabled={inactive}
                                  onClick={() => {
                                    setDecisions((old) => ({
                                      ...old,
                                      [line.id]: {
                                        duplicateToken: matches.duplicateToken!,
                                        linkTransactionId: match.id,
                                      },
                                    }));
                                    setMatches(undefined);
                                  }}
                                >
                                  Link existing
                                </Button>
                              )}
                            </div>
                          ))}
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={inactive}
                            onClick={() => {
                              setDecisions((old) => ({
                                ...old,
                                [line.id]: { duplicateToken: matches.duplicateToken! },
                              }));
                              setMatches(undefined);
                            }}
                          >
                            Import separately
                          </Button>
                        </>
                      )}
                    </div>
                  )}
                  {decisions[line.id] && (
                    <p>
                      {decisions[line.id]?.linkTransactionId
                        ? "Link existing selected"
                        : "Import separately selected"}
                    </p>
                  )}
                </>
              )}
            </li>
          );
        })}
      </ul>
      {editable && (
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={inactive || !account}
            onClick={() => void act(save)}
          >
            Save section review
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={
              inactive ||
              !savedTarget ||
              !pending.length ||
              pending.some((line) => !line.confirmed || Boolean(drafts[line.id]))
            }
            onClick={() =>
              void act(async () => {
                if (!(await guardApproval())) return;
                const result = await client.json(
                  approveResultSchema,
                  `${STATEMENT_ENDPOINT}/decide`,
                  {
                    ...reviewKey,
                    operation: "section-approve",
                    selected: pending.map((line) => line.id),
                    duplicateDecisions: decisions,
                  },
                );
                onOutcomes(result.outcomes);
                if (result.outcomes.some((outcome) => outcome.status === "imported"))
                  window.dispatchEvent(new Event(workspaceSyncRequestedEvent));
                if (result.outcomes.some((outcome) => outcome.status === "failed"))
                  setDecisions({});
                onChanged();
              })
            }
          >
            Approve section
          </Button>
        </div>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Line editor (transaction review; reuses B4.1 TransactionSelect)
// ---------------------------------------------------------------------------

function LineEditor({
  lines,
  persisted,
  editing,
  accounts,
  categories,
  accountId,
  busy,
  selected,
  selectableIds,
  duplicateCheck,
  persistedDuplicate,
  completeCheck,
  patchLine,
  onToggle,
  matchReview,
  onReviewMatches,
  onApprove,
  onIgnore,
}: {
  lines: EditableLine[];
  persisted: StoredStatementLine[];
  editing: boolean;
  accounts: AccountOption[];
  categories: CategoryOption[];
  accountId: string | null;
  busy: boolean;
  selected: Record<string, boolean>;
  selectableIds: string[];
  duplicateCheck: (line: EditableLine) => boolean;
  persistedDuplicate: (line: StoredStatementLine) => boolean;
  completeCheck: (line: EditableLine) => boolean;
  patchLine: (key: string, patch: Partial<EditableLine>) => void;
  onToggle: (id: string) => void;
  matchReview: StatementMatchReview | undefined;
  onReviewMatches: (id: string, approveIfNoMatches: boolean) => void;
  onApprove: (id: string, decision?: DuplicateDecision) => void;
  onIgnore: (id: string) => void;
}) {
  if (lines.length === 0) {
    return <p className="text-sm text-muted-foreground">No transaction lines yet.</p>;
  }
  return (
    <div className="space-y-2">
      {persisted.length > 0 && (
        <p className="text-sm text-muted-foreground">
          Review saved lines; correct and save, then approve. Approval is re-checked by the backend.
        </p>
      )}
      {lines.map((line) => {
        const resolvedAccount = line.accountId ?? accountId;
        const account = accounts.find((a) => a.id === resolvedAccount);
        const methods = account?.methods ?? [];
        const duplicate = duplicateCheck(line);
        const specialized = requiresSpecializedWorkflow(line.description);
        const complete = completeCheck(line);
        const imported = line.decision === "imported";
        const ignored = line.decision === "ignored";
        const serverLine = line.sourceLineId
          ? persisted.find((p) => p.id === line.sourceLineId)
          : undefined;
        const selectable =
          !!line.sourceLineId && !line.decision && selectableIds.includes(line.sourceLineId);
        const serverDuplicate = serverLine ? persistedDuplicate(serverLine) : false;
        const resolution =
          matchReview?.lineId === line.sourceLineId && selectable ? matchReview : undefined;
        return (
          <div key={line.key} className="space-y-2 rounded-md border p-2 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              {line.sourceLineId && selectable && !serverDuplicate ? (
                <input
                  type="checkbox"
                  aria-label={`Select ${line.description || "line"} for approval`}
                  checked={!!selected[line.sourceLineId]}
                  disabled={busy}
                  onChange={() => onToggle(line.sourceLineId!)}
                />
              ) : null}
              {imported && (
                <Badge tone="muted">
                  {serverLine?.linkedExisting ? "Linked to existing transaction" : "Approved"}
                </Badge>
              )}
              {ignored && <Badge tone="muted">Ignored</Badge>}
              {!line.decision && duplicate && <Badge tone="amber">Possible duplicate</Badge>}
              {!line.decision && serverDuplicate && !duplicate && (
                <Badge tone="amber">Possible duplicate</Badge>
              )}
              {!line.decision && specialized && <Badge tone="amber">Specialized workflow</Badge>}
              {line.sourceLine && (
                <span className="text-xs text-muted-foreground">source line {line.sourceLine}</span>
              )}
              {line.lastFourDigits && (
                <span className="text-xs text-muted-foreground">•••• {line.lastFourDigits}</span>
              )}
            </div>

            <div className="grid gap-2 sm:grid-cols-2">
              <label>
                Amount (INR)
                <input
                  className={`${inputClass} mt-1`}
                  inputMode="decimal"
                  value={line.amountText}
                  disabled={busy || !editing}
                  onChange={(event) => patchLine(line.key, { amountText: event.target.value })}
                />
              </label>
              <label>
                Date
                <input
                  className={`${inputClass} mt-1`}
                  type="date"
                  value={line.localDate}
                  disabled={busy || !editing}
                  onChange={(event) => patchLine(line.key, { localDate: event.target.value })}
                />
              </label>
              <label className="sm:col-span-2">
                Description
                <input
                  className={`${inputClass} mt-1`}
                  value={line.description}
                  maxLength={500}
                  disabled={busy || !editing}
                  onChange={(event) => patchLine(line.key, { description: event.target.value })}
                />
              </label>
              <label>
                Last 4 digits
                <input
                  className={`${inputClass} mt-1`}
                  inputMode="numeric"
                  maxLength={4}
                  value={line.lastFourDigits}
                  disabled={busy || !editing}
                  onChange={(event) =>
                    patchLine(line.key, {
                      lastFourDigits: event.target.value.replace(/\D/g, "").slice(0, 4),
                    })
                  }
                />
              </label>
              <label className="flex items-center gap-2 self-end">
                <input
                  type="checkbox"
                  checked={line.isCredit}
                  disabled={busy || !editing}
                  onChange={(event) => {
                    const isCredit = event.target.checked;
                    patchLine(line.key, {
                      isCredit,
                      type: typeAllowedForDirection(line.type, isCredit)
                        ? line.type
                        : defaultTypeForLine(isCredit),
                    });
                  }}
                />
                Credit (money in)
              </label>
              <Choice
                title="Transaction type"
                value={line.type}
                change={(value) => patchLine(line.key, { type: value as StatementLineType })}
                disabled={busy || !editing}
              >
                {statementLineTypes
                  .filter((type) => typeAllowedForDirection(type, line.isCredit))
                  .map((type) => (
                    <option key={type} value={type}>
                      {TYPE_LABEL[type]}
                    </option>
                  ))}
              </Choice>
              <Choice
                title="Account"
                value={resolvedAccount ?? ""}
                change={(value) => patchLine(line.key, { accountId: value || null })}
                disabled={busy || !editing}
              >
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                    {a.lastFourDigits ? ` •••• ${a.lastFourDigits}` : ""}
                  </option>
                ))}
              </Choice>
              <Choice
                title="Category"
                value={line.categoryId ?? ""}
                change={(value) => patchLine(line.key, { categoryId: value || null })}
                disabled={busy || !editing}
              >
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Choice>
              <Choice
                title="Payment method (optional)"
                value={line.paymentMethod ?? ""}
                change={(value) =>
                  patchLine(line.key, { paymentMethod: (value || null) as PaymentMethod | null })
                }
                disabled={busy || !editing}
              >
                {methods.map((method) => (
                  <option key={method} value={method}>
                    {PAYMENT_METHOD_LABEL[method]}
                  </option>
                ))}
              </Choice>
            </div>

            {!line.decision && duplicate && (
              <p className="text-xs">Possible duplicate in your ledger — check before approving.</p>
            )}
            {specialized && (
              <p className="text-xs">
                Looks like a card payment, transfer, withdrawal, EMI or repayment. Use the matching
                workflow; it cannot be approved here.
              </p>
            )}
            {!complete && !imported && !ignored && editing && (
              <span className="text-xs text-muted-foreground">
                Complete amount, date, account and category to save for approval.
              </span>
            )}
            {line.sourceText && (
              <details className="text-xs text-muted-foreground">
                <summary className="cursor-pointer">Source evidence</summary>
                <pre className="mt-1 max-h-32 overflow-auto break-words whitespace-pre-wrap">
                  {line.sourceText}
                </pre>
              </details>
            )}

            {/* Per-line approval on saved lines */}
            {line.sourceLineId && !line.decision && (
              <div className="flex flex-wrap gap-1">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy || !selectable}
                  onClick={() => onReviewMatches(line.sourceLineId!, !serverDuplicate)}
                >
                  {serverDuplicate ? "Review ledger matches" : "Approve"}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => onIgnore(line.sourceLineId!)}
                >
                  Ignore
                </Button>
              </div>
            )}
            {resolution?.duplicateToken && (
              <div className="space-y-2">
                <p>Review possible ledger matches for this source.</p>
                <ul className="space-y-1">
                  {resolution.matches.map((match) => (
                    <li key={match.id} className="flex flex-wrap items-center gap-2">
                      <Link
                        className="underline"
                        href={`/flow/detail/?id=${encodeURIComponent(match.id)}`}
                      >
                        {fmtDate(match.localDate)} · {formatPaise(match.amountMinor)} · {match.name}
                      </Link>
                      {match.linkable && (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={busy}
                          onClick={() =>
                            onApprove(resolution.lineId, {
                              duplicateToken: resolution.duplicateToken!,
                              linkTransactionId: match.id,
                            })
                          }
                        >
                          Link to this transaction
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() =>
                    onApprove(resolution.lineId, { duplicateToken: resolution.duplicateToken! })
                  }
                >
                  Record as separate transaction
                </Button>
              </div>
            )}
            {resolution && !resolution.duplicateToken && (
              <div className="flex flex-wrap items-center gap-2">
                <p>No matching ledger entries were found.</p>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => onApprove(resolution.lineId)}
                >
                  Approve transaction
                </Button>
              </div>
            )}
            {imported && line.transactionId && (
              <Link
                className="text-xs underline"
                href={`/flow/detail/?id=${encodeURIComponent(line.transactionId)}`}
              >
                View transaction
              </Link>
            )}
          </div>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Source adder
// ---------------------------------------------------------------------------

function StatementAdder({
  ownerId,
  busy,
  onAdded,
  onError,
}: {
  ownerId: string;
  busy: boolean;
  onAdded: () => void;
  onError: (message: string) => void;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [adding, setAdding] = useState(false);
  const [note, setNote] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  async function add() {
    if (!file) return;
    setNote("");
    if (file.type !== "application/pdf" || file.size < 1 || file.size > MAX_PDF_BYTES) {
      onError("Choose a PDF up to 4 MiB.");
      return;
    }
    setAdding(true);
    try {
      const form = new FormData();
      form.append("file", file, file.name);
      const response = await hostedFetch(`${RAW_STATEMENT_ENDPOINT}/source`, {
        method: "POST",
        headers: { "X-Panam-Workspace-Owner": ownerId },
        body: form,
      });
      const body = (await response.json().catch(() => null)) as {
        duplicate?: boolean;
        sourceRemoved?: boolean;
        filename?: string;
        error?: string;
      } | null;
      if (!response.ok) throw new Error(body?.error ?? "Could not add this statement.");
      setNote(
        body?.sourceRemoved
          ? "This PDF matches a removed source. Reviews with an approved row can restore the original PDF."
          : body?.duplicate
            ? "This PDF is already available in your reviews."
            : `Added ${body?.filename ?? file.name}.`,
      );
      setFile(null);
      if (inputRef.current) inputRef.current.value = "";
      onAdded();
    } catch (error) {
      onError(error instanceof Error ? error.message : "Could not add this statement.");
    } finally {
      setAdding(false);
    }
  }

  return (
    <div className="space-y-2 rounded-md border p-3">
      <p className="font-medium">Add a statement</p>
      <p className="text-sm text-muted-foreground">
        Upload a PDF (up to 4 MiB). Nothing is added to your ledger until you review and approve
        lines. Scanned PDFs without extractable text need manual review.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <input
          ref={inputRef}
          type="file"
          accept="application/pdf,.pdf"
          aria-label="Statement PDF"
          className="max-w-full text-sm"
          disabled={busy || adding}
          onChange={(event) => setFile(event.target.files?.[0] ?? null)}
        />
        <Button
          type="button"
          size="sm"
          disabled={busy || adding || !file}
          onClick={() => void add()}
        >
          {adding ? "Adding…" : "Add statement"}
        </Button>
      </div>
      {note && (
        <p role="status" className="text-sm">
          {note}
        </p>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Saved passwords
// ---------------------------------------------------------------------------

function SavedPasswordsPanel({
  entries,
  loading,
  error,
  onRemove,
  onRetry,
}: {
  entries: SavedPassword[] | undefined;
  loading: boolean;
  error: string;
  onRemove: (id: string) => void;
  onRetry: () => void;
}) {
  return (
    <details className="rounded-md border p-3">
      <summary className="cursor-pointer font-medium">Saved passwords</summary>
      <div className="mt-2 space-y-2 text-sm">
        <p className="text-muted-foreground">
          Passwords are encrypted on the server (AES-256-GCM) and never returned to this device.
          Saving requires confirming a successful unlock. Replacement requires proving the new
          password unlocks a matching statement. Deletion does not require the original statement or
          password. Saved passwords are kept in your account and available on any authenticated
          device.
        </p>
        {error ? (
          <p role="alert" className="text-destructive">
            {error}{" "}
            <button type="button" className="underline" onClick={onRetry}>
              Retry
            </button>
          </p>
        ) : loading && entries === undefined ? (
          <p role="status">Loading saved passwords…</p>
        ) : !entries || entries.length === 0 ? (
          <p>No saved passwords.</p>
        ) : (
          <ul className="divide-y rounded border">
            {entries.map((entry) => (
              <li key={entry.id} className="flex flex-wrap items-center justify-between gap-2 p-2">
                <span className="break-words">{savedPasswordLabel(entry)}</span>
                <DeleteButton label="Delete saved password" onClick={() => onRemove(entry.id)} />
              </li>
            ))}
          </ul>
        )}
      </div>
    </details>
  );
}

function savedPasswordLabel(entry: SavedPassword): string {
  const parts: string[] = [];
  parts.push(entry.institutionKey ? `Institution ${entry.institutionKey}` : "Any institution");
  if (entry.accountId) {
    parts.push(`Account ${entry.accountName ? `${entry.accountName} ` : ""}${entry.accountId}`);
  } else {
    parts.push("Any account");
  }
  parts.push(
    entry.ruleId
      ? `Rule ${entry.ruleSender ? `${entry.ruleSender} ` : ""}${entry.ruleId}`
      : "Any rule",
  );
  const when = entry.updatedAt ?? entry.createdAt;
  if (when) parts.push(`Updated ${when}`);
  return parts.join(" · ");
}

// ---------------------------------------------------------------------------
// Section
// ---------------------------------------------------------------------------

export function StatementReviews({
  client,
  ownerId,
  ruleId = null,
}: {
  client: FinancialImportsClient;
  ownerId: string;
  ruleId?: string | null;
}) {
  const ctx = useRepoContext();
  const [data, setData] = useState<Statement[]>();
  const [accounts, setAccounts] = useState<AccountOption[]>([]);
  const [categories, setCategories] = useState<CategoryOption[]>([]);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [localAccounts, setLocalAccounts] = useState<Account[]>([]);
  const [error, setError] = useState("");
  const [outcomes, setOutcomes] = useState<StatementOutcome[]>([]);
  const [page, setPage] = useState(0);
  const [reload, setReload] = useState(0);
  const [busy, setBusy] = useState(false);
  const [savedPasswords, setSavedPasswords] = useState<SavedPassword[]>();
  const [passwordsError, setPasswordsError] = useState("");

  const reloadStatements = useCallback(() => setReload((n) => n + 1), []);

  useEffect(() => {
    function onSubmitted(event: Event) {
      if ((event as CustomEvent<string>).detail !== ownerId) return;
      setPage(0);
      reloadStatements();
    }
    window.addEventListener(statementSourceSubmittedEvent, onSubmitted);
    return () => window.removeEventListener(statementSourceSubmittedEvent, onSubmitted);
  }, [ownerId, reloadStatements]);

  // Server-authoritative accounts + categories for mapping; approval is re-checked server-side.
  useEffect(() => {
    let alive = true;
    void client
      .json(emailReviews, "/reviews?offset=0")
      .then((reviews) => {
        if (!alive) return;
        setAccounts(reviews.accounts);
        setCategories(reviews.categories);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [client, reload]);

  // Local synced ledger for advisory reconciliation + duplicate hints.
  useEffect(() => {
    if (!ctx) return;
    let alive = true;
    void Promise.all([
      accountsRepository(ctx).list(),
      transactionsRepository(ctx).list(),
      categoriesRepository(ctx).list(),
    ])
      .then(([localAccts, txns, cats]) => {
        if (!alive) return;
        setLocalAccounts(localAccts);
        setTransactions(txns);
        setAccounts((current) =>
          current.length
            ? current
            : localAccts
                .filter((a) => a.type === "bank" || a.type === "creditCard")
                .map((a) => ({
                  id: a.id,
                  name: a.name,
                  type: a.type as "bank" | "creditCard",
                  lastFourDigits: a.lastFourDigits,
                  methods: paymentMethods.filter((m) => isPaymentMethodCompatible(m, a)),
                })),
        );
        setCategories((current) =>
          current.length ? current : cats.map((c) => ({ id: c.id, name: c.name })),
        );
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [ctx, reload]);

  useEffect(() => {
    let alive = true;
    void Promise.resolve().then(() => {
      if (alive) setError("");
    });
    void client
      .json(statementsSchema, `${STATEMENT_ENDPOINT}?offset=${page * PAGE_SIZE}`)
      .then((result) => {
        if (alive) setData(result.statements);
      })
      .catch(() => {
        if (alive) setError("Could not load statements. Refresh to try again.");
      });
    return () => {
      alive = false;
    };
  }, [client, page, reload]);

  // Staged Gmail PDFs can be added from Financial Imports history.
  useEffect(() => {
    async function onStaged(event: Event) {
      const detail = (event as CustomEvent<{ messageId: string; attachmentId: string }>).detail;
      if (!detail?.messageId || !detail?.attachmentId) return;
      setBusy(true);
      setError("");
      try {
        const form = new FormData();
        form.set("messageId", detail.messageId);
        form.set("attachmentId", detail.attachmentId);
        await client.request(`${STATEMENT_ENDPOINT}/source`, form);
        setPage(0);
        reloadStatements();
      } catch (error) {
        setError(error instanceof Error ? error.message : "Could not add staged statement.");
      } finally {
        setBusy(false);
      }
    }
    window.addEventListener(STAGED_STATEMENT_EVENT, onStaged);
    return () => window.removeEventListener(STAGED_STATEMENT_EVENT, onStaged);
  }, [client, reloadStatements]);

  const loadPasswords = useCallback(async () => {
    try {
      const result = await client.json(savedPasswordsSchema, `${STATEMENT_ENDPOINT}/passwords`);
      setSavedPasswords(result.credentials);
      setPasswordsError("");
    } catch {
      setPasswordsError("Could not load saved passwords. Refresh to try again.");
    }
  }, [client]);

  useEffect(() => {
    void Promise.resolve().then(() => loadPasswords());
  }, [loadPasswords, reload]);

  async function removeSavedPassword(id: string) {
    try {
      await client.json(z.unknown(), `${STATEMENT_ENDPOINT}/passwords`, {
        operation: "delete",
        id,
      });
      await loadPasswords();
    } catch (error) {
      setPasswordsError(
        error instanceof Error ? error.message : "Could not remove saved password.",
      );
    }
  }

  // Guard approval on pending local changes, like B4.1.
  const guardApproval = useCallback(async (): Promise<boolean> => {
    if (!ctx || !isDownloadedWorkspace(ctx, ownerId)) {
      setError("Open your authenticated cloud workspace to approve statement entries.");
      return false;
    }
    try {
      if (await hasQueuedWorkspaceChanges(ctx)) {
        window.dispatchEvent(new Event(workspaceSyncRequestedEvent));
        setError(
          "This device has pending ledger changes. Once they sync or are resolved, review matches and try again.",
        );
        return false;
      }
    } catch {
      setError("Could not check pending ledger changes. Reopen your cloud workspace and retry.");
      return false;
    }
    return true;
  }, [ctx, ownerId]);

  const successfulOutcomes = outcomes.filter((outcome) => outcome.status === "imported");
  const linkedOutcomes = successfulOutcomes.filter((outcome) => outcome.linkedExisting).length;
  const approvedOutcomes = successfulOutcomes.length - linkedOutcomes;

  return (
    <section className="admin-section space-y-3" aria-labelledby="statement-reviews">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold" id="statement-reviews">
          Statement review
        </h2>
        <Button variant="outline" disabled={busy} onClick={reloadStatements}>
          Refresh statements
        </Button>
      </div>
      <p className="text-sm text-muted-foreground">
        Review extracted fields, map accounts, correct lines and approve. Unknown fields are shown
        as “{UNKNOWN_LABEL}”. Approval uses existing backend safeguards; nothing is merged silently.
      </p>

      <StatementAdder
        ownerId={ownerId}
        busy={busy}
        onAdded={() => {
          setPage(0);
          reloadStatements();
        }}
        onError={setError}
      />

      <SavedPasswordsPanel
        entries={savedPasswords}
        loading={savedPasswords === undefined && !passwordsError}
        error={passwordsError}
        onRemove={(id) => void removeSavedPassword(id)}
        onRetry={() => void loadPasswords()}
      />

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {outcomes.some((o) => o.status === "failed") && (
        <ul role="alert" className="space-y-1 text-sm text-destructive">
          {outcomes
            .filter((o) => o.status === "failed")
            .map((o) => (
              <li key={o.id}>{o.message ?? "Could not approve this line."}</li>
            ))}
        </ul>
      )}
      {successfulOutcomes.length > 0 && (
        <div role="status" className="space-y-1 text-sm">
          {approvedOutcomes > 0 && (
            <p>
              {approvedOutcomes === 1
                ? "Statement row approved."
                : `${approvedOutcomes} statement rows approved.`}
            </p>
          )}
          {linkedOutcomes > 0 && (
            <p>
              {linkedOutcomes === 1
                ? "Source row linked to an existing transaction."
                : `${linkedOutcomes} source rows linked to existing transactions.`}
            </p>
          )}
        </div>
      )}

      {!data && !error && <p role="status">Loading statements…</p>}
      {data?.length === 0 && <p>No statements yet. Add a PDF to begin.</p>}
      {data && data.length > 0 && (
        <ul className="divide-y rounded-lg border">
          {data.map((statement) => (
            <StatementCard
              key={statement.id}
              statement={statement}
              client={client}
              accounts={accounts}
              categories={categories}
              transactions={transactions}
              localAccounts={localAccounts}
              ctx={ctx}
              busy={busy}
              ruleId={statement.sourceRuleId ?? ruleId}
              onChanged={reloadStatements}
              onOutcomes={setOutcomes}
              onSavedPassword={() => void loadPasswords()}
              onRemoveSavedPassword={() => void loadPasswords()}
              onError={setError}
              guardApproval={guardApproval}
            />
          ))}
        </ul>
      )}

      <div className="flex gap-2">
        {page > 0 && (
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => {
              setData(undefined);
              setPage(page - 1);
            }}
          >
            Previous
          </Button>
        )}
        {data && data.length >= PAGE_SIZE && (
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => {
              setData(undefined);
              setPage(page + 1);
            }}
          >
            Next
          </Button>
        )}
      </div>
    </section>
  );
}
