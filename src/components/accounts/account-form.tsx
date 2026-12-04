"use client";

import { ImageField } from "../ui/payment-identity";
import { controlClass } from "../ui/finance";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import type { Account, AccountType, CardNetwork } from "@/domain/models/entities";
import { formatPaise, parseRupees } from "@/domain/money";
import {
  CARD_NETWORKS,
  validateAccountDraft,
  type AccountDraftInput,
} from "@/domain/services/account-validation";
import { runUnitOfWork } from "@/data/repositories/unit-of-work";
import { startOfLocalDayInstant, toLocalDate } from "@/domain/dates";
import { toAppError, type AppError } from "@/lib/result";
import { useRepoContext } from "@/state/use-repo-context";

import { CARD_NETWORK_LABEL } from "./account-types";

type Mode = "create" | "edit";

const ACCOUNT_TYPES: readonly AccountType[] = ["bank", "cash", "wallet", "creditCard"];
const TYPE_LABEL: Record<AccountType, string> = {
  bank: "Bank",
  cash: "Cash",
  wallet: "Wallet",
  creditCard: "Credit card",
};

function paiseToInput(minor: number | undefined): string {
  if (minor === undefined) return "";
  const sign = minor < 0 ? "-" : "";
  const abs = Math.abs(minor);
  const rupees = Math.floor(abs / 100);
  const paise = abs % 100;
  return `${sign}${rupees}.${String(paise).padStart(2, "0")}`;
}

export function AccountForm({
  mode,
  account,
  hasOtherCash,
  initialType = "bank",
  onSaved,
  onCancel,
  backHref = "/accounts/",
}: {
  mode: Mode;
  account?: Account;
  /** Another cash account already exists (excluding the one being edited). */
  hasOtherCash: boolean;
  backHref?: string;
  initialType?: AccountType;
  onSaved?: () => void;
  onCancel?: () => void;
}) {
  const ctx = useRepoContext();
  const router = useRouter();

  const [logoBusy, setLogoBusy] = useState(false);
  const [artBusy, setArtBusy] = useState(false);
  const [logoImage, setLogo] = useState(account?.logoImage);
  const [cardArtwork, setArtwork] = useState(account?.cardArtwork);
  const [name, setName] = useState(account?.name ?? "");
  const [type, setType] = useState<AccountType>(account?.type ?? initialType);
  const [balance, setBalance] = useState(() => paiseToInput(account?.balanceMinor ?? 0));
  const [creditLimit, setCreditLimit] = useState(() => paiseToInput(account?.creditLimitMinor));
  const [statementDay, setStatementDay] = useState(() =>
    account?.statementDay !== undefined ? String(account.statementDay) : "",
  );
  const [dueDay, setDueDay] = useState(() =>
    account?.dueDay !== undefined ? String(account.dueDay) : "",
  );
  const [network, setNetwork] = useState<CardNetwork | "">(account?.network ?? "");
  const [annualFee, setAnnualFee] = useState(() => paiseToInput(account?.annualFeeMinor));
  const [feeWaiverTarget, setFeeWaiverTarget] = useState(() =>
    paiseToInput(account?.feeWaiverSpendTargetMinor),
  );
  const [feeYearStart, setFeeYearStart] = useState(account?.feeYearStartDate ?? "");
  const [lastFour, setLastFour] = useState(account?.lastFourDigits ?? "");
  const [statementFetchDay, setStatementFetchDay] = useState(() =>
    account?.statementFetchDay !== undefined ? String(account.statementFetchDay) : "",
  );

  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const isCard = type === "creditCard";

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (logoBusy || artBusy) return;
    setError(null);

    if (!ctx) {
      setError("Local storage is not ready. Try again.");
      return;
    }

    // Money parsing (integer paise; no floating money).
    const balanceResult = parseRupees(balance === "" ? "0" : balance, { allowZero: true });
    if (!balanceResult.ok) {
      setError(balanceResult.error.message);
      return;
    }

    const creditLimitParsed = parseOptionalMoney(creditLimit);
    if (!creditLimitParsed.ok) {
      setError(creditLimitParsed.error.message);
      return;
    }
    const annualFeeParsed = parseOptionalMoney(annualFee);
    if (!annualFeeParsed.ok) {
      setError(annualFeeParsed.error.message);
      return;
    }
    const feeWaiverParsed = parseOptionalMoney(feeWaiverTarget);
    if (!feeWaiverParsed.ok) {
      setError(feeWaiverParsed.error.message);
      return;
    }

    const statementDayNum = parseOptionalDay(statementDay);
    if (statementDayNum !== undefined && statementDayNum === null) {
      setError("Statement day must be a whole number 1–31.");
      return;
    }
    const dueDayNum = parseOptionalDay(dueDay);
    if (dueDayNum !== undefined && dueDayNum === null) {
      setError("Due day must be a whole number 1–31.");
      return;
    }
    const statementFetchNum = parseOptionalDay(statementFetchDay);
    if (statementFetchNum !== undefined && statementFetchNum === null) {
      setError("Statement download day must be a whole number 1–31.");
      return;
    }

    const input: AccountDraftInput = {
      name,
      type,
      balanceMinor: balanceResult.value,
      creditLimitMinor: creditLimitParsed.value ?? undefined,
      statementDay: statementDayNum ?? undefined,
      dueDay: dueDayNum ?? undefined,
      network: network === "" ? undefined : network,
      annualFeeMinor: annualFeeParsed.value ?? undefined,
      feeWaiverSpendTargetMinor: feeWaiverParsed.value ?? undefined,
      feeYearStartDate: feeYearStart.trim() === "" ? undefined : feeYearStart.trim(),
      lastFourDigits: lastFour.trim() === "" ? undefined : lastFour.trim(),
      statementFetchDay: statementFetchNum ?? undefined,
    };

    const validated = validateAccountDraft(input);
    if (!validated.ok) {
      setError(validated.error.message);
      return;
    }

    // Only one cash account (FP-AC-003); repository also enforces.
    if (type === "cash" && hasOtherCash) {
      setError("Only one cash account is allowed.");
      return;
    }

    setSaving(true);
    try {
      await runUnitOfWork(ctx, async (uow) => {
        if (mode === "create") {
          await uow.accounts.create({
            ...validated.value,
            ...(logoImage && { logoImage }),
            ...(isCard && cardArtwork && { cardArtwork }),
          });
        } else if (account) {
          // Editing an existing account: for a card, replace card fields;
          // clear optional fields that were removed.
          const patch = buildUpdatePatch(validated.value);
          // Balance editing is NOT silent direct patching: record a signed
          // `adjustment` transaction for the delta to keep balance + history consistent.
          const desiredBalance = validated.value.balanceMinor;
          const currentBalance = account.balanceMinor;
          delete patch.balanceMinor;
          await uow.accounts.update(account.id, {
            ...patch,
            logoImage,
            cardArtwork,
          } as Partial<Account>);
          if (desiredBalance !== currentBalance) {
            const localDate = toLocalDate(Date.now());
            await uow.transactions.create({
              amountMinor: desiredBalance - currentBalance,
              occurredAt: startOfLocalDayInstant(localDate),
              localDate,
              note: "Account balance adjustment",
              type: "adjustment",
              accountId: account.id,
              isSplit: false,
              isLendingRepayment: false,
              isCardPaymentSettlement: false,
            });
          }
          await uow.rebuildEvents();
        }
      });
      if (onSaved) onSaved();
      else router.push("/accounts/");
    } catch (thrown) {
      const appError: AppError = toAppError(thrown, {
        kind: "storage",
        code: "storage.unavailable",
        message: "The account could not be saved. Your local data has not been changed.",
      });
      setError(appError.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className={`w-full max-w-2xl space-y-6 ${onSaved && onCancel ? "mx-auto" : ""}`}>
      {!onSaved && (
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight md:text-3xl">
            {mode === "create" ? "Add account" : "Edit account"}
          </h1>
        </div>
      )}

      <form onSubmit={onSubmit} className="space-y-4" noValidate>
        <Field label="Account name" htmlFor="name" required>
          <input
            id="name"
            className={inputClass}
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            maxLength={200}
          />
        </Field>

        <ImageField
          onBusy={setLogoBusy}
          label="Account logo"
          value={logoImage}
          onChange={setLogo}
        />
        {isCard && (
          <ImageField
            card
            onBusy={setArtBusy}
            label="Card artwork"
            value={cardArtwork}
            onChange={setArtwork}
          />
        )}
        <Field label="Account type" htmlFor="type">
          <select
            id="type"
            className={inputClass}
            value={type}
            onChange={(e) => setType(e.target.value as AccountType)}
          >
            {ACCOUNT_TYPES.map((t) => (
              <option key={t} value={t} disabled={t === "cash" && hasOtherCash && type !== "cash"}>
                {TYPE_LABEL[t]}
                {t === "cash" && hasOtherCash && type !== "cash" ? " (already used)" : ""}
              </option>
            ))}
          </select>
          {type === "cash" && hasOtherCash ? (
            <p className="text-xs text-muted-foreground">Only one cash account is allowed.</p>
          ) : null}
        </Field>

        <Field label={mode === "create" ? "Opening balance" : "Current balance"} htmlFor="balance">
          <input
            id="balance"
            inputMode="decimal"
            className={inputClass}
            value={balance}
            onChange={(e) => setBalance(e.target.value)}
            placeholder="0.00"
          />
          <p className="text-xs text-muted-foreground">
            {isCard
              ? "Enter rupees. A positive balance is money owed."
              : "Enter the balance in rupees."}
          </p>
          {mode === "edit" && account ? (
            <p className="text-xs text-muted-foreground">
              Current: {formatPaise(account.balanceMinor)}. Changing this records a balance
              adjustment.
            </p>
          ) : null}
        </Field>

        {type === "bank" && (
          <Field label="Debit card network (optional)" htmlFor="debit-network">
            <select
              id="debit-network"
              className={inputClass}
              value={network}
              onChange={(e) => setNetwork(e.target.value as CardNetwork | "")}
            >
              <option value="">No debit card specified</option>
              {CARD_NETWORKS.map((n) => (
                <option key={n} value={n}>
                  {CARD_NETWORK_LABEL[n] ?? n}
                </option>
              ))}
            </select>
          </Field>
        )}
        {isCard ? (
          <details className="space-y-4 border-y py-3">
            <summary className="cursor-pointer text-sm font-medium">
              Credit limit, statement dates & fees
            </summary>

            <Field label="Credit limit (optional)" htmlFor="creditLimit">
              <input
                id="creditLimit"
                inputMode="decimal"
                className={inputClass}
                value={creditLimit}
                onChange={(e) => setCreditLimit(e.target.value)}
                placeholder="0.00"
              />
            </Field>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field label="Statement day (1–31, optional)" htmlFor="statementDay">
                <input
                  id="statementDay"
                  inputMode="numeric"
                  className={inputClass}
                  value={statementDay}
                  onChange={(e) => setStatementDay(e.target.value)}
                  placeholder="e.g. 20"
                />
              </Field>
              <Field label="Due day (1–31, optional)" htmlFor="dueDay">
                <input
                  id="dueDay"
                  inputMode="numeric"
                  className={inputClass}
                  value={dueDay}
                  onChange={(e) => setDueDay(e.target.value)}
                  placeholder="e.g. 5"
                />
              </Field>
            </div>
            <p className="text-xs text-muted-foreground">
              Month-end is clamped; due day before statement day falls in the next month.
            </p>

            <Field label="Card network (optional)" htmlFor="network">
              <select
                id="network"
                className={inputClass}
                value={network}
                onChange={(e) => setNetwork(e.target.value as CardNetwork | "")}
              >
                <option value="">Unspecified</option>
                {CARD_NETWORKS.map((n) => (
                  <option key={n} value={n}>
                    {CARD_NETWORK_LABEL[n] ?? n}
                  </option>
                ))}
              </select>
            </Field>

            <Field label="Annual fee (optional)" htmlFor="annualFee">
              <input
                id="annualFee"
                inputMode="decimal"
                className={inputClass}
                value={annualFee}
                onChange={(e) => setAnnualFee(e.target.value)}
                placeholder="0.00"
              />
              <p className="text-xs text-muted-foreground">No automatic fee is charged.</p>
            </Field>

            <Field label="Fee-waiver spend target (optional)" htmlFor="feeWaiverTarget">
              <input
                id="feeWaiverTarget"
                inputMode="decimal"
                className={inputClass}
                value={feeWaiverTarget}
                onChange={(e) => setFeeWaiverTarget(e.target.value)}
                placeholder="0.00"
              />
            </Field>

            <Field label="Fee period start date (optional)" htmlFor="feeYearStart">
              <input
                id="feeYearStart"
                type="date"
                className={inputClass}
                value={feeYearStart}
                onChange={(e) => setFeeYearStart(e.target.value)}
              />
            </Field>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field label="Last four digits (optional)" htmlFor="lastFour">
                <input
                  id="lastFour"
                  inputMode="numeric"
                  className={inputClass}
                  value={lastFour}
                  onChange={(e) => setLastFour(e.target.value)}
                  maxLength={4}
                  autoComplete="off"
                />
                <p className="text-xs text-muted-foreground">
                  Used only for statement matching; never displayed.
                </p>
              </Field>
              <Field label="Statement download day (1–31, optional)" htmlFor="statementFetchDay">
                <input
                  id="statementFetchDay"
                  inputMode="numeric"
                  className={inputClass}
                  value={statementFetchDay}
                  onChange={(e) => setStatementFetchDay(e.target.value)}
                  placeholder="e.g. 1"
                />
              </Field>
            </div>
          </details>
        ) : null}

        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}

        <div className="flex flex-wrap gap-3">
          <Button type="submit" disabled={saving || logoBusy || artBusy}>
            {saving ? "Saving…" : mode === "create" ? "Add account" : "Save changes"}
          </Button>
          {onCancel ? (
            <Button variant="outline" type="button" onClick={onCancel}>
              Cancel
            </Button>
          ) : (
            <Button asChild type="button" variant="outline">
              <Link href={backHref}>Cancel</Link>
            </Button>
          )}
        </div>
      </form>
    </section>
  );
}

const inputClass = `w-full ${controlClass}`;

function Field({
  label,
  htmlFor,
  required,
  children,
}: {
  label: string;
  htmlFor: string;
  required?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="space-y-1">
      <label htmlFor={htmlFor} className="text-sm font-medium">
        {label}
        {required ? <span className="text-destructive"> *</span> : null}
      </label>
      {children}
    </div>
  );
}

/** `undefined` = absent; `null` = invalid. */
function parseOptionalDay(value: string): number | null | undefined {
  if (value.trim() === "") return undefined;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 31) return null;
  return n;
}

function parseOptionalMoney(
  value: string,
): { ok: true; value: number | null } | { ok: false; error: AppError } {
  if (value.trim() === "") return { ok: true, value: null };
  const parsed = parseRupees(value, { allowZero: true });
  if (!parsed.ok) return { ok: false, error: parsed.error };
  return { ok: true, value: parsed.value };
}

function buildUpdatePatch(
  draft: import("@/domain/models/entities").Draft<Account>,
): Partial<Account> {
  const patch: Partial<Account> = {
    name: draft.name,
    type: draft.type,
  };
  // Replace optional card fields: clear ones no longer provided.
  const optionalKeys = [
    "creditLimitMinor",
    "statementDay",
    "dueDay",
    "network",
    "annualFeeMinor",
    "feeWaiverSpendTargetMinor",
    "feeYearStartDate",
    "lastFourDigits",
    "statementFetchDay",
  ] as const;
  for (const key of optionalKeys) {
    // Use `undefined` to clear; repository patch merge sets undefined.
    (patch as Record<string, unknown>)[key] = draft[key];
  }
  return patch;
}
