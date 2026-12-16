"use client";

import { hostedFetch } from "@/lib/hosted-integrations";
import { useCallback, useEffect, useId, useMemo, useState } from "react";
import { z } from "zod";

import {
  extractInvestmentDocument,
  hasExplicitInvestmentOperation,
  dematReinvestmentDate,
  dematTradeGross,
} from "@/domain/import/investmentDocument";
import { newId } from "@/lib/ids";
import { formatPaise, parseRupees } from "@/domain/money";
import { compatibleTransferHoldings } from "@/domain/services/investment-disposals";
import { acquisitionGrossMinor } from "@/domain/investment-decimal";
import type {
  Account,
  Investment,
  InvestmentOccurrence,
  Transaction,
} from "@/domain/models/entities";
import { accountsRepository } from "@/data/repositories/accounts";
import {
  compatibleDistributionCredit,
  compatibleDistributionDebit,
  eligibleDistributionAccount,
} from "@/data/investment-distributions";
import { prepareInvestmentPurchase } from "@/data/investment-purchase-evidence";
import { compatibleDematPurchaseDebit, lotPaymentId } from "@/data/investment-purchase-links";
import {
  investmentOccurrencesRepository,
  investmentsRepository,
} from "@/data/repositories/investments";
import { transactionsRepository } from "@/data/repositories/transactions";
import { importReviewProgress } from "@/lib/import-review-progress";
import { savedPasswordsSchema, type SavedPassword } from "@/lib/statement-review";
import {
  ASSET_LABEL,
  KIND_LABEL,
  TRANSACTION_KIND_LABEL,
  UNKNOWN,
  canApproveValuation,
  investmentApproveResultSchema,
  investmentUnlockResultSchema,
  investmentsSchema,
  matchInvestments,
  type InvestmentApproval,
  type InvestmentCandidateView,
  type InvestmentImportView,
  type InvestmentLine,
  type InvestmentOutcome,
} from "@/lib/investment-review";
import { Button } from "@/components/ui/button";
import { DeleteButton } from "@/components/ui/icon-action-button";
import { TransactionSelect } from "@/components/transactions/transaction-select";
import { controlClass } from "@/components/ui/finance";
import { useRepoContext } from "@/state/use-repo-context";
import { workspaceSyncRequestedEvent } from "@/state/use-workspace-sync";
import { RestoreImportSource } from "./restore-import-source";
import type { FinancialImportsClient } from "./financial-imports";

const ENDPOINT = "/investments";
const RAW = "/api/financial-imports/investments";
const PASSWORDS_ENDPOINT = "/api/financial-imports/statements/passwords";
export const STAGED_INVESTMENT_EVENT = "panam:add-staged-investment";

type Client = FinancialImportsClient;

type BookedPayments = {
  accounts: Account[];
  transactions: Transaction[];
  contributions: InvestmentOccurrence[];
};

const noBookedPayments: BookedPayments = { accounts: [], transactions: [], contributions: [] };

function Badge({
  tone,
  children,
}: {
  tone: "amber" | "muted" | "info";
  children: React.ReactNode;
}) {
  const cls =
    tone === "amber"
      ? "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-400"
      : tone === "info"
        ? "border-primary/40 bg-primary/10"
        : "border-border text-muted-foreground";
  return <span className={`rounded border px-1.5 py-0.5 text-xs ${cls}`}>{children}</span>;
}

const field = (label: string, value: string | null | undefined) => (
  <div className="text-sm">
    <span className="text-muted-foreground">{label}: </span>
    <span>{value ?? UNKNOWN}</span>
  </div>
);

function originLabel(origin: string) {
  if (origin === "extracted") return "extracted";
  if (origin === "inferred") return "inferred";
  return "unavailable";
}

export function InvestmentReviews({ client, ownerId }: { client: Client; ownerId: string }) {
  const ctx = useRepoContext();
  const id = useId();
  const [imports, setImports] = useState<InvestmentImportView[] | undefined>(undefined);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [page, setPage] = useState(0);
  const [localInvestments, setLocalInvestments] = useState<Investment[]>([]);
  const [paymentSnapshot, setPaymentSnapshot] = useState<{
    context: typeof ctx;
    ownerId: string;
    payments: BookedPayments;
  }>();
  const bookedPayments =
    paymentSnapshot?.context === ctx && paymentSnapshot?.ownerId === ownerId
      ? paymentSnapshot.payments
      : noBookedPayments;
  const [savedPasswords, setSavedPasswords] = useState<SavedPassword[] | undefined>(undefined);
  const [passwordsError, setPasswordsError] = useState("");

  const [reload, setReload] = useState(0);
  const reloadNow = useCallback(() => setReload((n) => n + 1), []);

  useEffect(() => {
    let alive = true;
    void Promise.resolve()
      .then(() => client.json(investmentsSchema, `${ENDPOINT}?offset=${page * 20}`))
      .then((result) => {
        if (alive) setImports(result.imports);
      })
      .catch((e) => {
        if (alive) {
          setError(e instanceof Error ? e.message : "Could not load investment reviews.");
          setImports((cur) => cur ?? []);
        }
      });
    return () => {
      alive = false;
    };
  }, [client, page, reload]);

  // local synced investments for advisory matching
  useEffect(() => {
    if (!ctx) return;
    let alive = true;
    void investmentsRepository(ctx)
      .list()
      .then((list) => {
        if (alive) setLocalInvestments(list.filter((i) => !i.deletedAt));
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [ctx, imports]);

  // Local payments are picker suggestions. Approval checks the current server ledger.
  useEffect(() => {
    if (!ctx) return;
    let alive = true;
    const occurrences = investmentOccurrencesRepository(ctx);
    void Promise.all([
      accountsRepository(ctx).list(),
      transactionsRepository(ctx).list(),
      Promise.all(localInvestments.map(({ id }) => occurrences.listByParent(id))),
    ])
      .then(([accounts, transactions, contributions]) => {
        if (alive)
          setPaymentSnapshot({
            context: ctx,
            ownerId,
            payments: { accounts, transactions, contributions: contributions.flat() },
          });
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [ctx, imports, localInvestments, ownerId]);

  // reuse existing saved-password management (B4.2); authoritative server list
  const loadPasswords = useCallback(async () => {
    try {
      const r = await hostedFetch(PASSWORDS_ENDPOINT, {
        headers: { "X-Panam-Workspace-Owner": ownerId },
        cache: "no-store",
      });
      const body = savedPasswordsSchema.parse(await r.json());
      if (!r.ok) throw new Error("Could not load saved passwords.");
      setSavedPasswords(body.credentials);
      setPasswordsError("");
    } catch (e) {
      setPasswordsError(e instanceof Error ? e.message : "Could not load saved passwords.");
      setSavedPasswords((cur) => cur ?? []);
    }
  }, [ownerId]);
  useEffect(() => {
    void Promise.resolve().then(() => loadPasswords());
  }, [loadPasswords]);

  // staged Gmail investment emails / staged PDF attachments -> owner-scoped source
  useEffect(() => {
    async function onStaged(event: Event) {
      const detail = (event as CustomEvent<{ messageId: string; attachmentId: string }>).detail;
      if (!detail?.messageId || !detail?.attachmentId) return;
      setBusy(true);
      setError("");
      try {
        const form = new FormData();
        form.append("messageId", detail.messageId);
        form.append("attachmentId", detail.attachmentId);
        await client.request(`${ENDPOINT}/source`, form);
        setPage(0);
        reloadNow();
        document.getElementById(`${id}-investment-reviews`)?.scrollIntoView?.();
      } catch (e) {
        setError(e instanceof Error ? e.message : "Could not add staged investment.");
      } finally {
        setBusy(false);
      }
    }
    window.addEventListener(STAGED_INVESTMENT_EVENT, onStaged);
    return () => window.removeEventListener(STAGED_INVESTMENT_EVENT, onStaged);
  }, [client, id, reloadNow]);

  async function upload(file: File | null) {
    if (!file) return;
    if (file.type !== "application/pdf" || file.size < 1 || file.size > 4 * 1024 * 1024) {
      setError("Choose a PDF up to 4 MiB.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const form = new FormData();
      form.append("file", file, file.name);
      const response = await hostedFetch(`${RAW}/source`, {
        method: "POST",
        headers: { "X-Panam-Workspace-Owner": ownerId },
        body: form,
      });
      const body = (await response.json().catch(() => null)) as {
        error?: string;
        sourceRemoved?: boolean;
      } | null;
      if (!response.ok) throw new Error(body?.error ?? "Could not add this investment statement.");
      if (body?.sourceRemoved)
        setError(
          "This PDF matches a removed source. Reviews with an applied row can restore the original PDF.",
        );
      setPage(0);
      reloadNow();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not add this investment statement.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="admin-section space-y-3" aria-labelledby={`${id}-investment-reviews`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold" id={`${id}-investment-reviews`}>
          Investment review
        </h2>
        <div className="flex gap-2">
          <label className={`${controlClass} cursor-pointer`}>
            Upload investment PDF
            <input
              type="file"
              accept="application/pdf"
              className="sr-only"
              disabled={busy}
              onChange={(e) => {
                void upload(e.target.files?.[0] ?? null);
                e.target.value = "";
              }}
            />
          </label>
          <Button variant="outline" disabled={busy} onClick={() => reloadNow()}>
            Refresh
          </Button>
        </div>
      </div>
      <p className="text-sm text-muted-foreground">
        Demat/CAS statements and staged investment emails. Extracted facts need confirmation;
        approving a valuation updates market value only — not quantity, cost basis or purchase
        history.
      </p>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {imports === undefined && <p role="status">Loading investment reviews…</p>}
      {imports && imports.length === 0 && (
        <p>No investment statements yet. Upload a PDF or add a staged investment.</p>
      )}
      {imports?.map((imp) => (
        <InvestmentCard
          key={imp.id}
          imp={imp}
          investments={localInvestments}
          bookedPayments={bookedPayments}
          busy={busy}
          onChanged={reloadNow}
          onError={setError}
          ownerId={ownerId}
          client={client}
        />
      ))}
      {imports && imports.length >= 20 && (
        <div className="flex gap-2">
          <Button
            variant="outline"
            disabled={page === 0}
            onClick={() => setPage((p) => Math.max(0, p - 1))}
          >
            Previous
          </Button>
          <Button variant="outline" onClick={() => setPage((p) => p + 1)}>
            Next
          </Button>
        </div>
      )}

      {/* Reuse existing saved-password management; no plaintext is shown. */}
      <details className="rounded-md border p-3">
        <summary className="cursor-pointer font-medium">Saved passwords</summary>
        <p className="mt-2 text-sm text-muted-foreground">
          Remembered passwords are encrypted server-side and reused for unlocking. Manage saved
          credentials in <em>Statement review → Saved passwords</em>; replacement requires proving
          the new password unlocks a matching statement. No plaintext or key material is shown.
        </p>
        {savedPasswords === undefined && !passwordsError && (
          <p role="status">Loading saved passwords…</p>
        )}
        {passwordsError && (
          <p role="alert" className="text-sm text-destructive">
            {passwordsError}
          </p>
        )}
        {savedPasswords && savedPasswords.length === 0 && (
          <p className="text-sm">No saved passwords.</p>
        )}
        {savedPasswords && savedPasswords.length > 0 && (
          <ul className="mt-2 space-y-1 text-sm">
            {savedPasswords.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  {p.institutionKey ?? UNKNOWN} · {p.accountName ?? p.ruleSender ?? "Any scope"}
                </span>
                <DeleteButton
                  label="Delete saved password"
                  disabled={busy}
                  onClick={async () => {
                    await hostedFetch(PASSWORDS_ENDPOINT, {
                      method: "POST",
                      headers: {
                        "X-Panam-Workspace-Owner": ownerId,
                        "content-type": "application/json",
                      },
                      body: JSON.stringify({ operation: "delete", id: p.id }),
                    });
                    void loadPasswords();
                  }}
                />
              </li>
            ))}
          </ul>
        )}
      </details>
    </section>
  );
}

function InvestmentCard({
  imp,
  investments,
  bookedPayments,
  busy,
  onChanged,
  onError,
  ownerId,
  client,
}: {
  imp: InvestmentImportView;
  investments: Investment[];
  bookedPayments: BookedPayments;
  busy: boolean;
  onChanged: () => void;
  onError: (m: string) => void;
  ownerId: string;
  client: Client;
}) {
  const [password, setPassword] = useState("");
  const [passwordRequired, setPasswordRequired] = useState(false);
  const [malformed, setMalformed] = useState(false);
  const [unlocking, setUnlocking] = useState(false);
  const [unlockError, setUnlockError] = useState("");
  const [sessionUnlocked, setSessionUnlocked] = useState(false);
  const [rawText, setRawText] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [approving, setApproving] = useState(false);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [outcomes, setOutcomes] = useState<InvestmentOutcome[]>([]);
  // B4.3b.1 remember-password (reuse existing encrypted credential vault + management)
  const [unlockToken, setUnlockToken] = useState<string | null>(null);
  const [lastUsedPassword, setLastUsedPassword] = useState<string | null>(null);
  const [rememberNote, setRememberNote] = useState("");

  const meta = imp.metadata;
  const extractionLocked = imp.lines.some(
    (line) => line.decision === "applied" || line.transactionId !== null,
  );

  const progress = importReviewProgress(imp.lines);
  const status = imp.sourceDeletedAt
    ? "Source removed"
    : progress === "empty"
      ? malformed
        ? "Malformed source"
        : passwordRequired
          ? "Password required"
          : "Incomplete extraction"
      : {
          accepted: "Applied",
          ignored: "Ignored",
          "review-complete": "Review complete",
          "partially-reviewed": "Partially reviewed",
          pending: "Ready for review",
        }[progress];
  const holdings = useMemo(
    () => imp.lines.filter((l) => l.kind === "holding-snapshot" || l.kind === "valuation-update"),
    [imp.lines],
  );
  const transactions = useMemo(
    () =>
      imp.lines.filter((l) => l.kind === "investment-transaction" || l.kind === "cash-flow-event"),
    [imp.lines],
  );
  const approvable = holdings.filter(canApproveValuation);
  const selected = useMemo(() => holdings.filter(canApproveValuation).map((l) => l.id), [holdings]);

  async function unlock() {
    setUnlocking(true);
    setUnlockError("");
    try {
      const result = await client.json(investmentUnlockResultSchema, `${ENDPOINT}/unlock`, {
        id: imp.id,
        ...(password ? { password } : {}),
        accountId: null,
        ruleId: null,
        institution: meta?.institution ?? null,
      });
      if (result.status === "malformed") {
        setMalformed(true);
        setUnlockError("This PDF could not be read.");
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
      setRawText(result.text);
      // B4.3b.1 capture successful-unlock proof + verified password for optional remember.
      setUnlockToken(result.unlockToken ?? null);
      setLastUsedPassword(result.canRemember && password ? password : null);
      setRememberNote("");
      if (!extractionLocked) {
        const parsed = extractInvestmentDocument(result.text, investments);
        await client.json(z.unknown(), `${ENDPOINT}/extract`, {
          id: imp.id,
          revision: imp.revision,
          metadata: {
            institution: parsed.institution,
            accountMasked: parsed.accountMasked,
            periodStart: parsed.periodStart,
            periodEnd: parsed.periodEnd,
            valuationDate: parsed.valuationDate,
            currency: parsed.currency,
            format: parsed.format,
          },
          candidates: parsed.candidates.map((candidate) => ({
            ...candidate,
            sourceProof: result.sourceProofs?.[candidate.sourceLine],
          })),
        });
        onChanged();
      }
      // remembered password is read automatically by backend unlock; no plaintext retained here.
      setPassword("");
    } catch (e) {
      setUnlockError(e instanceof Error ? e.message : "Could not unlock.");
    } finally {
      setUnlocking(false);
    }
  }

  async function rememberPassword() {
    if (!unlockToken || !lastUsedPassword) return;
    setRememberNote("");
    try {
      const r = await hostedFetch(PASSWORDS_ENDPOINT, {
        method: "POST",
        headers: { "X-Panam-Workspace-Owner": ownerId, "content-type": "application/json" },
        body: JSON.stringify({
          operation: "save",
          statementId: imp.id,
          documentType: "investment",
          unlockToken,
          confirmedUnlocked: true,
          accountId: null,
          ruleId: null,
          institutionKey: meta?.institution ?? null,
          password: lastUsedPassword,
        }),
      });
      if (!r.ok) {
        const b = (await r.json().catch(() => null)) as { error?: string } | null;
        throw new Error(b?.error ?? "Could not remember password.");
      }
      // single-use proof consumed; clear; original password not retained
      setUnlockToken(null);
      setLastUsedPassword(null);
      setRememberNote("Password remembered securely.");
    } catch (e) {
      setRememberNote(e instanceof Error ? e.message : "Could not remember password.");
    }
  }

  async function approveValuation(
    ids: string[],
    financial?: { investmentId: string; approval: InvestmentApproval },
  ) {
    if (!ids.length) return;
    setApproving(true);
    setOutcomes([]);
    try {
      const investmentMapping: Record<string, string> = {};
      for (const lid of ids) if (mapping[lid]) investmentMapping[lid] = mapping[lid]!;
      if (financial) investmentMapping[ids[0]!] = financial.investmentId;
      const result = await client.json(investmentApproveResultSchema, `${ENDPOINT}/decide`, {
        operation: "approve",
        id: imp.id,
        revision: imp.revision,
        selected: ids,
        confirmed: true,
        investmentMapping,
        ...(financial && { financialApprovals: { [ids[0]!]: financial.approval } }),
      });
      setOutcomes(result.outcomes);
      if (result.outcomes.some((o) => o.status === "applied")) {
        window.dispatchEvent(new Event(workspaceSyncRequestedEvent));
        onChanged();
      }
    } catch (e) {
      onError(e instanceof Error ? e.message : "Could not approve.");
    } finally {
      setApproving(false);
    }
  }

  return (
    <article className="space-y-3 rounded-md border p-3" aria-label={imp.sourceName}>
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="font-medium">{imp.sourceName}</div>
          <div className="text-sm text-muted-foreground">
            {meta?.institution ?? UNKNOWN} · {meta?.accountMasked ?? UNKNOWN} · {periodLabel(meta)}{" "}
            · <Badge tone="muted">{status}</Badge>
          </div>
        </div>
        {!imp.sourceDeletedAt && (
          <DeleteButton
            label="Remove source"
            disabled={busy}
            onClick={() => setConfirmDelete(true)}
          />
        )}
      </header>

      {!imp.sourceDeletedAt && (
        <div className="space-y-2">
          <Button variant="outline" disabled={unlocking || busy} onClick={() => void unlock()}>
            {unlocking ? "Working…" : extractionLocked ? "Read source" : "Read / re-read source"}
          </Button>
          {extractionLocked && (
            <p className="text-sm text-muted-foreground">Applied valuation evidence is locked.</p>
          )}
          {passwordRequired && (
            <div className="flex flex-wrap items-center gap-2">
              <label className={controlClass}>
                PDF password
                <input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoComplete="off"
                />
              </label>
              <Button disabled={unlocking || !password} onClick={() => void unlock()}>
                Unlock
              </Button>
              <span className="text-sm text-muted-foreground">
                A remembered saved password is tried automatically. No password is returned.
              </span>
            </div>
          )}
          {unlockError && (
            <p role="alert" className="text-sm text-destructive">
              {unlockError}
            </p>
          )}
          {malformed && (
            <p role="alert" className="text-sm text-destructive">
              This source is malformed and cannot be parsed.
            </p>
          )}
          {/* Remember-password after successful unlocking; reuses existing encrypted credential
              vault + saved-password management. Explicit consent; single-use proof; no plaintext. */}
          {sessionUnlocked && unlockToken && lastUsedPassword && (
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="outline" disabled={busy} onClick={() => void rememberPassword()}>
                Remember password securely
              </Button>
              <span className="text-sm text-muted-foreground">
                Explicit consent; encrypted server-side; never shown.
              </span>
            </div>
          )}
          {sessionUnlocked && !lastUsedPassword && (
            <p className="text-sm text-muted-foreground">
              A remembered saved password is applied automatically. Manage saved credentials below.
            </p>
          )}
          {rememberNote && (
            <p role="status" className="text-sm text-muted-foreground">
              {rememberNote}
            </p>
          )}
        </div>
      )}

      {imp.sourceDeletedAt && (
        <p className="text-sm text-muted-foreground">
          Source removed. Approved financial records are preserved.
        </p>
      )}
      {imp.sourceDeletedAt && extractionLocked && (
        <RestoreImportSource
          client={client}
          endpoint={ENDPOINT}
          id={imp.id}
          busy={busy}
          onRestored={onChanged}
          onError={onError}
        />
      )}

      {/* extracted summary + provenance */}
      <div className="grid gap-1 rounded-md bg-muted/30 p-2 sm:grid-cols-2">
        {field("Institution", meta?.institution ?? UNKNOWN)}
        {field("Masked account", meta?.accountMasked ?? UNKNOWN)}
        {field("Period", periodLabel(meta))}
        {field("Valuation date", meta?.valuationDate ?? UNKNOWN)}
        {field("Currency", meta?.currency ?? UNKNOWN)}
        {field("Format", meta?.format ?? UNKNOWN)}
      </div>

      {imp.lines.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No investment rows were extracted.
          {!imp.sourceDeletedAt && " Re-read the source to review unsupported fields."}
        </p>
      ) : (
        <>
          {/* Holding / valuation review */}
          <section className="space-y-2" aria-label="Holdings">
            <h3 className="text-sm font-semibold">Holdings & valuation ({holdings.length})</h3>
            {holdings.length === 0 && (
              <p className="text-sm text-muted-foreground">No holding snapshots extracted.</p>
            )}
            {holdings.map((l) => (
              <HoldingLine
                key={l.id}
                line={l}
                investments={investments}
                mapping={mapping}
                setMapping={setMapping}
                approvable={canApproveValuation(l)}
              />
            ))}
          </section>

          {/* Approvable investment transactions + cash-flow */}
          <section className="space-y-2" aria-label="Investment transactions">
            <h3 className="text-sm font-semibold">
              Purchases, sales, dividends, charges, taxes & transfers ({transactions.length})
            </h3>
            <p className="text-sm text-muted-foreground">
              Match each line to its holding and confirm the statement amounts before recording it.
              These approvals record historical evidence without moving cash.
            </p>
            {transactions.length === 0 && (
              <p className="text-sm text-muted-foreground">None extracted.</p>
            )}
            {transactions.map((l) => (
              <TransactionLine
                key={JSON.stringify([
                  l.id,
                  l.extracted.sourceProof,
                  l.extracted.transactionKind,
                  l.extracted.date,
                ])}
                line={l}
                investments={investments}
                bookedPayments={bookedPayments}
                mapping={mapping}
                setMapping={setMapping}
                onApprove={(id, investmentId, approval) =>
                  approveValuation([id], { investmentId, approval })
                }
                busy={approving}
              />
            ))}
          </section>

          {/* individual + bulk valuation approval */}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              disabled={approving || !approvable.length || !!imp.sourceDeletedAt}
              onClick={() => void approveValuation(selected)}
            >
              {approving ? "Approving…" : `Approve valuation (${approvable.length})`}
            </Button>
            <span className="text-sm text-muted-foreground">
              Requires confirming an existing investment match. Valuation only.
            </span>
          </div>
        </>
      )}

      {outcomes.length > 0 && (
        <ul className="space-y-1 text-sm" aria-label="Outcomes">
          {outcomes.map((o) => (
            <li
              key={o.id}
              className={
                o.status === "applied"
                  ? "text-emerald-700 dark:text-emerald-400"
                  : "text-amber-700 dark:text-amber-400"
              }
            >
              {o.status === "applied"
                ? `Applied valuation to ${o.investmentId}`
                : `Not applied${o.message ? `: ${o.message}` : ""}`}
            </li>
          ))}
        </ul>
      )}

      {/* source deletion confirmation */}
      {confirmDelete && (
        <div
          role="alertdialog"
          aria-label="Confirm source removal"
          className="space-y-2 rounded-md border p-3"
        >
          <p className="text-sm">
            Remove this source? This removes the PDF and verbatim excerpts. Shared attachments stay
            until their final active reference is removed. Applied valuations, source fingerprints
            and review links remain. Saved passwords stay until separately deleted.
          </p>
          <div className="flex gap-2">
            <Button
              variant="destructive"
              disabled={busy}
              onClick={async () => {
                try {
                  await client.json(z.unknown(), `${ENDPOINT}/decide`, {
                    operation: "delete-source",
                    id: imp.id,
                  });
                  setConfirmDelete(false);
                  onChanged();
                } catch (error) {
                  onError(error instanceof Error ? error.message : "Could not remove the source.");
                }
              }}
            >
              Confirm remove source
            </Button>
            <Button variant="outline" onClick={() => setConfirmDelete(false)}>
              Cancel
            </Button>
          </div>
        </div>
      )}

      {void rawText}
      {void busy}
    </article>
  );
}

function HoldingLine({
  line,
  investments,
  mapping,
  setMapping,
  approvable,
}: {
  line: InvestmentLine;
  investments: Investment[];
  mapping: Record<string, string>;
  setMapping: (fn: (m: Record<string, string>) => Record<string, string>) => void;
  approvable: boolean;
}) {
  const c: InvestmentCandidateView = (line.confirmed ?? line.extracted) as InvestmentCandidateView;
  const match = matchInvestments(c, investments);
  const kind = line.kind;
  const chosen = mapping[line.id] ?? match.investment?.id ?? "";
  const asset = c.assetType ? (ASSET_LABEL[c.assetType] ?? c.assetType) : UNKNOWN;
  const value = c.marketValueMinor ?? null;
  return (
    <article className="space-y-1 rounded-md border p-2 text-sm">
      <div className="flex flex-wrap items-center gap-1">
        <Badge tone="info">{KIND_LABEL[kind]}</Badge>
        <strong>{c.securityName ?? UNKNOWN}</strong>
        {c.isin && <Badge tone="muted">ISIN {c.isin}</Badge>}
        <Badge tone="muted">{asset}</Badge>
        {line.decision === "applied" && <Badge tone="info">Applied</Badge>}
        {line.decision === "ignored" && <Badge tone="muted">Ignored</Badge>}
      </div>
      <div className="grid gap-1 sm:grid-cols-2">
        {field("Quantity", c.quantity?.value ?? UNKNOWN)}
        {field("NAV / unit price", c.unitPriceDecimal?.value ?? UNKNOWN)}
        {field("Market value", value ? formatPaise(value.minor) : UNKNOWN)}
        {field(
          "Invested amount",
          c.amountMinor && kind !== "holding-snapshot"
            ? formatPaise(c.amountMinor.minor)
            : c.amountMinor
              ? formatPaise(c.amountMinor.minor)
              : UNKNOWN,
        )}
        {field("Valuation date", c.valuationDate ?? c.date ?? UNKNOWN)}
        {field("Source line", `line ${c.sourceLine}`)}
      </div>
      <p className="text-xs text-muted-foreground">
        Provenance:{" "}
        {Object.entries(c.provenance ?? {})
          .map(([k, v]) => `${k}=${originLabel(v.origin)}`)
          .join(", ") || UNKNOWN}
      </p>
      {c.sourceText && <p className="text-xs text-muted-foreground">Source: {c.sourceText}</p>}
      {/* flags */}
      <div className="flex flex-wrap gap-1">
        {match.ambiguous && <Badge tone="amber">Ambiguous match</Badge>}
        {c.ambiguousMatch && <Badge tone="amber">Ambiguous identifier</Badge>}
        {c.quantityDiscrepancy && <Badge tone="amber">Quantity discrepancy</Badge>}
        {c.possibleDuplicate && line.decision !== "applied" && (
          <Badge tone="amber">Possible duplicate</Badge>
        )}
      </div>
      {/* explicit investment mapping confirmation */}
      {approvable && !line.decision && (
        <label className="block">
          Confirm investment mapping
          <select
            className={controlClass}
            value={chosen}
            onChange={(e) => setMapping((m) => ({ ...m, [line.id]: e.target.value }))}
          >
            <option value="">Auto (reliable unique match) / choose…</option>
            {investments.map((inv) => (
              <option key={inv.id} value={inv.id}>
                {inv.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {!line.decision &&
        (match.investment ? (
          <p className="text-xs text-muted-foreground">
            Suggested match: {match.investment.name} (confirm; explicit confirmation required)
          </p>
        ) : (
          <p className="text-xs text-muted-foreground">
            No reliable automatic match; confirm an existing investment explicitly. Explicit
            confirmation required.
          </p>
        ))}
    </article>
  );
}

function TransactionLine({
  line,
  investments,
  bookedPayments,
  mapping,
  setMapping,
  onApprove,
  busy,
}: {
  line: InvestmentLine;
  investments: Investment[];
  bookedPayments: BookedPayments;
  mapping: Record<string, string>;
  setMapping: (fn: (m: Record<string, string>) => Record<string, string>) => void;
  onApprove: (lineId: string, investmentId: string, approval: InvestmentApproval) => void;
  busy: boolean;
}) {
  const c = (
    line.decision ? (line.confirmed ?? line.extracted) : line.extracted
  ) as InvestmentCandidateView;
  const transactionKind = c.transactionKind;
  const tk = transactionKind
    ? (TRANSACTION_KIND_LABEL[transactionKind] ?? transactionKind)
    : UNKNOWN;
  const amt = c.cashFlowMinor ?? c.amountMinor ?? null;
  const match = matchInvestments(c, investments);
  const chosen = line.investmentId ?? mapping[line.id] ?? match.investment?.id ?? "";
  const decided = line.decision === "applied" || line.decision === "ignored";
  const trade = transactionKind === "purchase" || transactionKind === "sale";
  const transfer = transactionKind === "transfer";
  const reinvest = /\breinvest\w*\b/i.test(c.sourceText);
  const acquisitionDate = dematReinvestmentDate(c.sourceText);
  const supported =
    c.sourceProof &&
    c.date &&
    !c.possibleDuplicate &&
    !c.quantityDiscrepancy &&
    hasExplicitInvestmentOperation(c) &&
    (transfer ? c.isin && c.quantity : trade ? c.quantity && c.unitPriceDecimal : amt) &&
    (!reinvest ||
      (transactionKind === "dividend" && acquisitionDate && c.quantity && c.unitPriceDecimal)) &&
    !(transactionKind === "tax" && /\b(?:tds|withhold\w*|withheld)\b/i.test(c.sourceText));
  const sourceHolding = investments.find(({ id }) => id === chosen);
  const destinations =
    transfer && sourceHolding?.accountId
      ? investments.filter(
          (holding) => holding.accountId && compatibleTransferHoldings(sourceHolding, holding),
        )
      : [];
  const [destinationId, setDestinationId] = useState("");
  const destination = destinations.find(({ id }) => id === destinationId);
  const [charges, setCharges] = useState<{ id: string; description: string; amount: string }[]>([]);
  const [complete, setComplete] = useState(false);
  const [gross, setGross] = useState("");
  const [net, setNet] = useState("");
  const [withheld, setWithheld] = useState("");
  const [error, setError] = useState("");
  const [paymentSelection, setPaymentSelection] = useState<{
    id: string;
    accountId: string | undefined;
    holdingId: string;
  }>();
  const existingTransactionId = paymentSelection?.id;
  const [grossChoice, setGrossChoice] = useState("");
  const reportedGross = dematTradeGross(c.sourceText);
  const sourceGross = reportedGross ? parseRupees(reportedGross, { allowZero: true }) : undefined;
  const calculatedGross = acquisitionGrossMinor(
    c.quantity?.value ?? "",
    c.unitPriceDecimal?.value ?? "",
  );
  const grossDisagrees =
    trade && sourceGross?.ok && calculatedGross.ok && sourceGross.value !== calculatedGross.value;
  const grossEvidence =
    grossDisagrees && grossChoice ? { confirmedGrossAmountMinor: Number(grossChoice) } : {};

  const directCharges = charges.flatMap((charge) => {
    const amount = parseRupees(charge.amount, { allowZero: true });
    return charge.description.trim() && amount.ok && amount.value >= 0
      ? [{ description: charge.description.trim(), amountMinor: amount.value }]
      : [];
  });
  const chargesValid = directCharges.length === charges.length;
  const purchase =
    transactionKind === "purchase" && supported && complete && chargesValid
      ? prepareInvestmentPurchase({
          id: line.id,
          acquiredOn: c.date!,
          quantity: c.quantity!.value,
          unitPriceDecimal: c.unitPriceDecimal!.value,
          ...(sourceGross?.ok ? { grossAmountMinor: sourceGross.value } : {}),
          ...grossEvidence,
          directCharges: { complete, items: directCharges },
          payment: { kind: "historical" },
        })
      : undefined;
  const paymentProvenance = new Set(
    bookedPayments.contributions
      .filter(
        ({ parentId, isContributed, deletedAt }) =>
          parentId === chosen && isContributed && deletedAt === undefined,
      )
      .map(({ linkedTransactionId }) => linkedTransactionId),
  );
  if (sourceHolding && !sourceHolding.isRecurring)
    paymentProvenance.add(sourceHolding.linkedTransactionId);
  const usedPurchasePayments = new Set(
    investments.flatMap(({ acquisition }) => (acquisition?.lots ?? []).map(lotPaymentId)),
  );
  const contributedPayments = new Set([
    ...investments.map(({ linkedTransactionId }) => linkedTransactionId),
    ...bookedPayments.contributions.map(({ linkedTransactionId }) => linkedTransactionId),
  ]);
  const cashAccounts = new Map(
    bookedPayments.accounts
      .filter(eligibleDistributionAccount)
      .map((account) => [account.id, account]),
  );
  const grossAmount = parseRupees(gross);
  const netAmount = transactionKind === "dividend" ? parseRupees(net) : grossAmount;
  const distributionPayment =
    transactionKind === "dividend" ? compatibleDistributionCredit : compatibleDistributionDebit;
  const linkable =
    !reinvest &&
    (transactionKind === "purchase" ||
      transactionKind === "dividend" ||
      transactionKind === "charge" ||
      transactionKind === "tax");
  const eligibleTransactions =
    linkable && c.date
      ? bookedPayments.transactions.filter((tx) => {
          if (!tx.accountId || !cashAccounts.has(tx.accountId) || usedPurchasePayments.has(tx.id))
            return false;
          if (transactionKind === "purchase") {
            const cost = purchase?.ok ? purchase.value.costMinor : undefined;
            return (
              cost !== undefined &&
              paymentProvenance.has(tx.id) &&
              compatibleDematPurchaseDebit(tx, cost, c.date!)
            );
          }
          return (
            netAmount.ok &&
            netAmount.value > 0 &&
            !contributedPayments.has(tx.id) &&
            distributionPayment(tx, tx.accountId, netAmount.value, c.date!)
          );
        })
      : [];
  const linkInvalid =
    paymentSelection &&
    (paymentSelection.holdingId !== chosen ||
      !eligibleTransactions.some(
        ({ id, accountId }) =>
          id === paymentSelection.id && accountId === paymentSelection.accountId,
      ));
  const paymentLink = existingTransactionId ? { existingTransactionId } : {};

  function submit() {
    if (!supported || !chosen) return;
    setError("");
    if (linkInvalid) {
      setError("Choose an eligible booked transaction or select historical evidence only.");
      return;
    }
    if (transactionKind === "transfer") {
      if (destination)
        onApprove(line.id, chosen, { kind: "transfer", destinationId: destination.id });
    } else if (transactionKind === "purchase" || transactionKind === "sale") {
      if (!chargesValid) {
        setError("Enter a description and a nonnegative amount for each charge.");
        return;
      }
      if (grossDisagrees && !grossChoice) {
        setError("Choose the gross amount to use for accounting.");
        return;
      }
      if (transactionKind === "sale" && !complete) return;
      onApprove(
        line.id,
        chosen,
        transactionKind === "purchase"
          ? {
              kind: "purchase",
              directCharges: { complete, items: directCharges },
              ...grossEvidence,
              ...paymentLink,
            }
          : { kind: "sale", directCharges, chargesComplete: true, ...grossEvidence },
      );
    } else if (
      transactionKind === "dividend" ||
      transactionKind === "charge" ||
      transactionKind === "tax"
    ) {
      const withholding = withheld.trim() ? parseRupees(withheld, { allowZero: true }) : undefined;
      if (
        !grossAmount.ok ||
        !netAmount.ok ||
        (withholding && !withholding.ok) ||
        grossAmount.value <= 0 ||
        netAmount.value <= 0 ||
        (withholding?.value ?? 0) < 0
      ) {
        setError("Enter positive whole-paise amounts and any actual withholding.");
        return;
      }
      onApprove(line.id, chosen, {
        kind: transactionKind,
        grossAmountMinor: grossAmount.value,
        netAmountMinor: netAmount.value,
        ...paymentLink,
        ...(withholding ? { withheldAmountMinor: withholding.value } : {}),
        ...(reinvest && acquisitionDate ? { reinvestedOn: acquisitionDate } : {}),
      });
    }
  }

  return (
    <article className="space-y-1 rounded-md border p-2 text-sm">
      <div className="flex flex-wrap items-center gap-1">
        <Badge tone="muted">{KIND_LABEL[line.kind]}</Badge>
        <Badge tone="amber">{tk}</Badge>
        {decided && (
          <Badge tone={line.decision === "applied" ? "info" : "muted"}>
            {line.decision === "applied" ? "Applied" : "Ignored"}
          </Badge>
        )}
        <strong>{c.securityName ?? UNKNOWN}</strong>
        {c.isin && <Badge tone="muted">ISIN {c.isin}</Badge>}
      </div>
      <div className="grid gap-1 sm:grid-cols-2">
        {field("Quantity", c.quantity?.value ?? UNKNOWN)}
        {field("Amount", amt ? formatPaise(amt.minor) : UNKNOWN)}
        {field("Date", c.date ?? UNKNOWN)}
        {field("Source line", `line ${c.sourceLine}`)}
      </div>
      <p className="text-xs text-muted-foreground">Source: {c.sourceText}</p>
      {(c.possibleDuplicate || c.quantityDiscrepancy || c.ambiguousMatch || !match.investment) && (
        <div className="flex flex-wrap gap-1">
          {c.ambiguousMatch && <Badge tone="amber">Ambiguous identifier</Badge>}
          {c.quantityDiscrepancy && <Badge tone="amber">Quantity discrepancy</Badge>}
          {c.possibleDuplicate && <Badge tone="amber">Possible duplicate</Badge>}
          {!match.investment && <Badge tone="amber">No automatic match</Badge>}
        </div>
      )}
      {!decided && !supported && (
        <p className="text-xs text-muted-foreground">
          Review only.{" "}
          {c.sourceProof
            ? "This line needs evidence or controls unavailable here."
            : "Unlock the source to verify financial evidence."}
        </p>
      )}
      {!decided && supported && (
        <label className="block">
          Confirm investment mapping
          <select
            className={controlClass}
            value={chosen}
            disabled={decided}
            onChange={(e) => {
              setPaymentSelection(undefined);
              setMapping((m) => ({ ...m, [line.id]: e.target.value }));
            }}
          >
            <option value="">Choose an existing investment…</option>
            {investments.map((inv) => (
              <option key={inv.id} value={inv.id}>
                {inv.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {!decided && supported && chosen && (
        <fieldset className="space-y-2" disabled={busy}>
          {transfer ? (
            <label className="block">
              Destination holding
              <select
                className={controlClass}
                value={destination?.id ?? ""}
                onChange={(event) => setDestinationId(event.target.value)}
              >
                <option value="">Choose the receiving holding…</option>
                {destinations.map(({ id, name }) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
          ) : trade ? (
            <>
              {grossDisagrees && (
                <label className="block">
                  Confirm gross amount
                  <select
                    className={controlClass}
                    value={grossChoice}
                    onChange={(event) => {
                      setPaymentSelection(undefined);
                      setGrossChoice(event.target.value);
                    }}
                  >
                    <option value="">Choose a gross amount…</option>
                    <option value={sourceGross.value}>
                      Source · {formatPaise(sourceGross.value)}
                    </option>
                    <option value={calculatedGross.value}>
                      Calculated · {formatPaise(calculatedGross.value)}
                    </option>
                  </select>
                </label>
              )}
              {charges.map((charge) => (
                <div className="flex flex-wrap items-end gap-2" key={charge.id}>
                  <label>
                    Charge description
                    <input
                      className={controlClass}
                      value={charge.description}
                      onChange={(event) => {
                        setPaymentSelection(undefined);
                        setCharges(
                          charges.map((row) =>
                            row.id === charge.id
                              ? { ...row, description: event.target.value }
                              : row,
                          ),
                        );
                      }}
                    />
                  </label>
                  <label>
                    Charge amount (INR)
                    <input
                      className={controlClass}
                      inputMode="decimal"
                      value={charge.amount}
                      onChange={(event) => {
                        setPaymentSelection(undefined);
                        setCharges(
                          charges.map((row) =>
                            row.id === charge.id ? { ...row, amount: event.target.value } : row,
                          ),
                        );
                      }}
                    />
                  </label>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setPaymentSelection(undefined);
                      setCharges(charges.filter((row) => row.id !== charge.id));
                    }}
                  >
                    Remove charge
                  </Button>
                </div>
              ))}
              <Button
                size="sm"
                variant="outline"
                disabled={charges.length >= 50}
                onClick={() => {
                  setPaymentSelection(undefined);
                  setCharges([...charges, { id: newId(), description: "", amount: "" }]);
                }}
              >
                Add charge
              </Button>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={complete}
                  onChange={(event) => {
                    setPaymentSelection(undefined);
                    setComplete(event.target.checked);
                  }}
                />
                All direct charges are listed, including when there were none
              </label>
            </>
          ) : (
            <div className="flex flex-wrap gap-2">
              <label>
                {transactionKind === "dividend" ? "Gross dividend (INR)" : "Actual charge (INR)"}
                <input
                  className={controlClass}
                  inputMode="decimal"
                  value={gross}
                  onChange={(event) => {
                    setPaymentSelection(undefined);
                    setGross(event.target.value);
                  }}
                />
              </label>
              {transactionKind === "dividend" && (
                <>
                  {reinvest && <p>Reinvested on {acquisitionDate}</p>}
                  <label>
                    Net dividend (INR)
                    <input
                      className={controlClass}
                      inputMode="decimal"
                      value={net}
                      onChange={(event) => {
                        setPaymentSelection(undefined);
                        setNet(event.target.value);
                      }}
                    />
                  </label>
                  <label>
                    Actual withholding (INR)
                    <input
                      className={controlClass}
                      inputMode="decimal"
                      value={withheld}
                      onChange={(event) => {
                        setPaymentSelection(undefined);
                        setWithheld(event.target.value);
                      }}
                    />
                  </label>
                </>
              )}
            </div>
          )}
          {linkable && (eligibleTransactions.length > 0 || existingTransactionId) && (
            <label className="block">
              Link to existing booked transaction
              <TransactionSelect
                id={`link-txn-${line.id}`}
                value={existingTransactionId ?? ""}
                onChange={({ target }) => {
                  const tx = eligibleTransactions.find(({ id }) => id === target.value);
                  setPaymentSelection(
                    tx ? { id: tx.id, accountId: tx.accountId, holdingId: chosen } : undefined,
                  );
                }}
                aria-label="Link investment evidence to existing booked transaction"
              >
                <option value="">None — historical evidence only</option>
                {eligibleTransactions.map((tx) => (
                  <option key={tx.id} value={tx.id}>
                    {tx.localDate} · {cashAccounts.get(tx.accountId!)?.name} ·{" "}
                    {formatPaise(tx.amountMinor)}
                    {tx.note ? ` · ${tx.note}` : ""}
                  </option>
                ))}
              </TransactionSelect>
            </label>
          )}
          {error && (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          )}
          <Button
            size="sm"
            disabled={(transactionKind === "sale" && !complete) || (transfer && !destination)}
            onClick={submit}
          >
            {transfer
              ? "Approve transfer"
              : reinvest
                ? "Approve direct reinvestment"
                : existingTransactionId
                  ? `Approve and link ${tk.toLowerCase()}`
                  : `Approve historical ${tk.toLowerCase()}`}
          </Button>
        </fieldset>
      )}
      {decided && chosen && (
        <p className="text-xs text-muted-foreground">
          Mapped to {investments.find((i) => i.id === chosen)?.name ?? UNKNOWN}.
        </p>
      )}
    </article>
  );
}

function periodLabel(meta: InvestmentImportView["metadata"]) {
  if (!meta) return UNKNOWN;
  const start = meta.periodStart ?? null;
  const end = meta.periodEnd ?? null;
  if (!start && !end) return UNKNOWN;
  return `${start ?? UNKNOWN} → ${end ?? UNKNOWN}`;
}
