"use client";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { EditButton } from "@/components/ui/icon-action-button";
import { extractPdfWithOcr, type PdfTextResult } from "@/data/pdf";
import { secretsService } from "@/data/secrets/aes";
import { importCandidatesRepository } from "@/data/repositories/import-candidates";
import {
  applyConfirmedCandidate,
  applyConfirmedCandidates,
  PossibleStatementMatchError,
} from "@/data/repositories/import-apply";
import { accountMappingsRepository } from "@/data/repositories/account-mappings";
import {
  hasEvidence,
  sourceKey,
} from "@/data/repositories/account-mappings";
import type { AccountMapping, AccountMappingSource } from "@/domain/models/supporting";
import type { Account } from "@/domain/models/entities";
import { prepareStatementCandidates } from "@/data/repositories/statement-candidates";
import type { ImportCandidate } from "@/domain/models/supporting";
import { formatPaise } from "@/domain/money";
import {
  parseStatementDocument,
  type ParsedStatementDocument,
} from "@/domain/import/statementDocument";
import { accountsRepository } from "@/data/repositories/accounts";
import { transactionsRepository } from "@/data/repositories/transactions";
import { useRepoContext } from "@/state/use-repo-context";

export function StatementImportScreen({
  title = "Bank/card statement import",
  source = "statement",
}: {
  title?: string;
  source?: string;
}) {
  const ctx = useRepoContext();
  const [pdf, setPdf] = useState<PdfTextResult | null>(null);
  const [document, setDocument] = useState<ParsedStatementDocument | null>(null);
  const [raw, setRaw] = useState("");
  const [password, setPassword] = useState("");
  const [rememberPassword, setRememberPassword] = useState(false);
  // Per-section account selection for multi-account documents. Each section posts
  // only to its own explicitly selected account; rows are never silently pooled into
  // a single document-wide account.
  const [sectionAccountIds, setSectionAccountIds] = useState<Record<string, string | null>>({});
  const [accounts, setAccounts] = useState<Account[]>([]);
  // FI2.6: local manual import account mapping (advisory, never automatic posting).
  const [institution, setInstitution] = useState("");
  const [rememberedMapping, setRememberedMapping] = useState<AccountMapping | null>(null);
  const [rememberMapping, setRememberMapping] = useState(false);
  const [mappingMessage, setMappingMessage] = useState("");
  const [mappingBusy, setMappingBusy] = useState(false);
  const [mappingConflict, setMappingConflict] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [status, setStatus] = useState("idle");
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [revision, refresh] = useState(0);
  const [candidates, setCandidates] = useState<ImportCandidate[]>([]);
  const [requiresConfirmation, setRequiresConfirmation] = useState<string[]>([]);
  const [confirmedSeparate, setConfirmedSeparate] = useState<string | null>(null);
  const reviewLock = useRef(false);
  const [reviewBusy, setReviewBusy] = useState(false);
  useEffect(() => {
    if (!ctx) return;
    let active = true;
    importCandidatesRepository(ctx)
      .list()
      .then((rows) => {
        if (active)
          setCandidates(
            rows.filter(
              (c) => c.kind === "transaction" && (c.status === "pending" || c.status === "edited"),
            ),
          );
      })
      .catch(() => {
        if (active) setError("Could not load the review queue.");
      });
    return () => {
      active = false;
    };
  }, [ctx, revision]);

  useEffect(() => {
    if (!ctx) return;
    let active = true;
    void accountsRepository(ctx).list().then((a) => {
      if (active)
        setAccounts(a.filter((ac) => ac.type === "bank" || ac.type === "creditCard"));
    });
    return () => {
      active = false;
    };
  }, [ctx]);

  // FI2.6: load the remembered account mapping for this statement source (advisory only).
  // Document-level mapping is advisory; per-section account selection governs posting.
  useEffect(() => {
    if (!ctx || !document) return;
    let active = true;
    void Promise.resolve().then(async () => {
      const lastFour = document.facts.accountLastFour ?? null;
      const inst = institution.trim() || null;
      const hasSourceEvidence = hasEvidence({
        institution: inst,
        accountType: "bank",
        lastFourDigits: lastFour,
      });
      if (hasSourceEvidence && inst) {
        try {
          const accounts = await accountsRepository(ctx).list();
          const candidates = await accountMappingsRepository(ctx).findCandidates(inst, lastFour);
          const valid = candidates.filter((m) => accounts.some((a) => a.id === m.targetAccountId));
          if (active) {
            if (valid.length === 1) {
              setRememberedMapping(valid[0]!);
            } else if (valid.length > 1) {
              // Same source evidence matches several remembered accounts: require explicit selection.
              setRememberedMapping(null);
              setMappingMessage(
                "Multiple remembered accounts match this source. Please select one explicitly.",
              );
            } else {
              setRememberedMapping(null);
            }
          }
        } catch {
          // Mapping lookup is advisory; a failure must not block statement review.
          if (active) setRememberedMapping(null);
        }
      } else if (active) {
        setRememberedMapping(null);
      }
    });
    return () => {
      active = false;
    };
  }, [ctx, document, institution]);

  async function loadContext() {
    if (!ctx) return { accounts: [], categories: [], transactions: [] };
    const [a, t] = await Promise.all([
      accountsRepository(ctx).list(),
      transactionsRepository(ctx).list(),
    ]);
    return { accounts: a, transactions: t };
  }
  async function processPdf(selected: File | null) {
    if (!ctx || !selected) return;
    setFile(selected);
    setStatus("processing");
    setError(null);
    setMessage(null);
    try {
      const context = await loadContext();
      let secretPassword = password;
      if (!secretPassword) {
        const saved = await secretsService(ctx).listByKind("pdfStatement");
        for (const record of saved) {
          const value = await secretsService(ctx).get(record.id);
          if (
            value.ok &&
            (!record.refId ||
              selected.name.includes(record.refId) ||
              selected.name === record.refId)
          ) {
            secretPassword = value.value;
            break;
          }
        }
      }
      const bytes = new Uint8Array(await selected.arrayBuffer());
      const extracted = await extractPdfWithOcr(bytes, secretPassword || undefined);
      setPdf(extracted);
      setRaw(extracted.text);
      const result = parseStatementDocument(extracted.text, context.transactions, context.accounts);
      setDocument(result);
      setStatus(extracted.hasExtractableText ? "ready" : "noExtractableText");
      if (rememberPassword && password) {
        const saved = await secretsService(ctx).set({
          kind: "pdfStatement",
          refId: selected.name,
          plaintext: password,
        });
        if (saved.ok) setRememberPassword(false);
        else setError(`Could not remember the PDF password. ${saved.error.message}`);
      }
      setMessage(
        extracted.hasExtractableText
          ? `${extracted.pageCount} pages; ${result.lines.length} candidate lines; ${result.rejected.length} rejected; no upload.`
          : "No readable text found after OCR. Try another file or paste the statement text.",
      );
    } catch {
      setStatus("error");
      setError(
        "PDF/OCR failed (possible password/unsupported/corrupt document); no transaction created; retry or type manual text. No sensitive details shown.",
      );
    }
  }
  function reparse(text: string) {
    setRaw(text);
    void loadContext().then(({ accounts: a, transactions: t }) =>
      setDocument(parseStatementDocument(text, t, a)),
    );
  }
  async function runReviewAction(action: () => Promise<void>) {
    if (reviewLock.current) return;
    reviewLock.current = true;
    setReviewBusy(true);
    setError(null);
    setMessage(null);
    try {
      await action();
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not complete the review action.");
    } finally {
      reviewLock.current = false;
      setReviewBusy(false);
    }
  }

  async function createCandidates() {
    if (!ctx || !document) return;
    const sections = document.sections;
    const unattributed = document.unattributed;
    const isMultiAccount = sections.length > 1;
    if (isMultiAccount) {
      const unselected = sections.find((s) => !sectionAccountIds[s.sectionId]);
      if (unselected) {
        setError("Select a target account for every section before preparing entries for review.");
        return;
      }
    }
    await runReviewAction(async () => {
      let possibleMatches = 0;
      // Prepare each section independently; unattributed rows are never queued for posting.
      // Each candidate carries its sectionId in the payload so approval routes to its own
      // section's confirmed account rather than last-four matching alone.
      for (const section of sections) {
        const { possibleMatches: matches } = await prepareStatementCandidates(
          ctx,
          section.lines,
          source,
          section.sectionId,
        );
        possibleMatches += matches;
      }
      refresh((value) => value + 1);
      setMessage(
        `Prepared ${document.lines.length - unattributed.length} attributed entries for review across ${sections.length} section${sections.length === 1 ? "" : "s"}. ${unattributed.length} unattributed row${unattributed.length === 1 ? "" : "s"} remain unresolved and cannot be posted. Possible ledger matches: ${possibleMatches}.`,
      );
    });
  }

  async function accept(candidate: ImportCandidate) {
    if (!ctx) return;
    await runReviewAction(async () => {
      try {
        // Posting boundary: route to this candidate's own section's explicitly confirmed
        // target account, never to last-four matching alone nor to a document-wide account.
        const payload = candidate.payload;
        const sectionId =
          payload && typeof payload === "object" && "sectionId" in payload
            ? (payload as { sectionId?: string }).sectionId ?? null
            : null;
        const confirmedAccount =
          sectionId && sectionAccountIds[sectionId] !== undefined
            ? sectionAccountIds[sectionId]!
            : null;
        const result = await applyConfirmedCandidate(ctx, candidate, confirmedAccount ? { accountId: confirmedAccount } : {}, {
          confirmSeparateStatementEntry: confirmedSeparate === candidate.id,
        });
        setConfirmedSeparate(null);
        setRequiresConfirmation((ids) => ids.filter((id) => id !== candidate.id));
        setCandidates((old) => old.filter((entry) => entry.id !== candidate.id));
        setMessage(result.alreadyImported ? "Entry was already imported." : "Entry imported.");
        // FI2.6: optionally persist the account mapping after a confirmed import.
        if (rememberMapping) {
          const accountId = confirmedAccount ?? (payload && typeof payload === "object" && "accountId" in payload
            ? (payload as { accountId?: string }).accountId
            : undefined);
          if (accountId) {
            await persistImportMapping(accountId);
            setRememberMapping(false);
          }
        }
      } catch (error) {
        if (error instanceof PossibleStatementMatchError)
          setRequiresConfirmation((ids) => [...ids, candidate.id]);
        throw error;
      }
    });
  }

  async function acceptAll() {
    if (!ctx) return;
    await runReviewAction(async () => {
      const result = await applyConfirmedCandidates(ctx, candidates);
      setConfirmedSeparate(null);
      const completed = new Set(result.applied.map((entry) => entry.candidateId));
      setCandidates((old) => old.filter((entry) => !completed.has(entry.id)));
      setRequiresConfirmation(
        result.failed
          .filter((entry) => entry.possibleStatementMatch)
          .map((entry) => entry.candidateId),
      );
      const imported = result.applied.filter((entry) => !entry.alreadyImported).length;
      setMessage(
        `Imported ${imported} entries. ${result.applied.length - imported} already imported. ${result.failed.length} still need review.`,
      );
      if (result.failed.length)
        setError([...new Set(result.failed.map((entry) => entry.message))].join(" "));
    });
  }

  // FI2.6: persist an explicitly confirmed account mapping (never automatic).
  async function persistImportMapping(accountId: string): Promise<void> {
    if (!ctx || !document) return;
    const account = await accountsRepository(ctx).get(accountId);
    if (!account) return;
    const lastFour = document.facts.accountLastFour ?? null;
    const source: AccountMappingSource = {
      institution: institution.trim() || null,
      accountType: account.type as "bank" | "creditCard",
      lastFourDigits: lastFour,
    };
    if (!hasEvidence(source)) {
      setMappingMessage("Institution and masked last-four digits are required to remember a mapping.");
      return;
    }
    setMappingBusy(true);
    setMappingMessage("");
    setMappingConflict(false);
    try {
      const key = sourceKey(source);
      const existing = await accountMappingsRepository(ctx).findBySource(key);
      if (existing && existing.targetAccountId !== accountId) {
        setMappingConflict(true);
        setMappingMessage(
          "A different account is already remembered for this source. Confirm the change to replace it.",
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

  async function correctImportMapping(accountId: string): Promise<void> {
    if (!ctx || !document) return;
    const account = await accountsRepository(ctx).get(accountId);
    if (!account) return;
    const lastFour = document.facts.accountLastFour ?? null;
    const source: AccountMappingSource = {
      institution: institution.trim() || null,
      accountType: account.type as "bank" | "creditCard",
      lastFourDigits: lastFour,
    };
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
  return (
    <section id="local-review" className="w-full space-y-4">
      <h2 className="text-lg font-semibold">{title}</h2>
      <p className="text-sm text-muted-foreground">
        Open a PDF or paste its text. Review the extracted dates, amounts and possible matches
        before importing.
      </p>
      {message ? <p role="status">{message}</p> : null}
      {error ? <p role="alert">{error}</p> : null}
      <label className="block">
        PDF
        <input
          type="file"
          className="block max-w-full text-sm"
          accept="application/pdf"
          onChange={(e) => void processPdf(e.target.files?.[0] ?? null)}
        />
      </label>
      <label className="block">
        Institution (for account mapping)
        <input
          className="rounded border px-2 py-1"
          type="text"
          value={institution}
          onChange={(e) => setInstitution(e.target.value)}
          aria-label="Statement issuing institution"
          placeholder="e.g. HDFC Bank"
        />
      </label>
      <div className="grid gap-2 sm:grid-cols-2">
        <input
          className="rounded border px-2 py-1"
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          aria-label="PDF password"
          placeholder="PDF password, if required"
          autoComplete="off"
        />
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={rememberPassword}
            onChange={(e) => setRememberPassword(e.target.checked)}
          />
          Remember this PDF password on this device (excluded from backups)
        </label>
      </div>
      <p className="text-xs">
        Progress: {status} · {pdf?.pageCount ?? 0} pages
      </p>
      <label className="block">
        Extracted text review / manual correction
        <textarea
          className="mt-1 min-h-32 w-full rounded border px-2 py-1"
          value={raw}
          onChange={(e) => reparse(e.target.value)}
        />
      </label>
      {pdf && !pdf.hasExtractableText ? (
        <Button variant="outline" onClick={() => void processPdf(file)}>
          Retry + OCR fallback
        </Button>
      ) : null}
      {document ? (
        <div className="space-y-3">
          <p className="text-sm">
            {document.sections.length} section{document.sections.length === 1 ? "" : "s"} detected ·
            {document.lines.length} extracted line{document.lines.length === 1 ? "" : "s"} ·
            {document.unattributed.length} unattributed row{document.unattributed.length === 1 ? "" : "s"}
          </p>
          {/* Unattributed rows: visible, unresolved, never posted. */}
          {document.unattributed.length > 0 && (
            <div className="rounded border border-amber-500/50 bg-amber-50 p-3 text-sm mt-2">
              <p className="font-medium text-amber-900">Unattributed rows (cannot be posted)</p>
              <p className="text-amber-700">
                These rows fall outside every detected account section and have no reliable
                account boundary. They remain unresolved and are excluded from review.
              </p>
              <ul className="mt-1 space-y-1 text-amber-800">
                {document.unattributed.map((line, i) => (
                  <li key={i} className="rounded border p-1">
                    {line.localDate} {line.description} {line.isCredit ? "credit" : "debit"} {formatPaise(
                      line.amountMinor,
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Each account section reviewed independently with its own target account. */}
          {document.sections.map((section) => (
            <div key={section.sectionId} className="rounded border p-3 space-y-2 mt-2">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <p className="font-semibold">
                    {section.institution ?? "Unknown institution"}
                    {section.accountLastFour ? ` • • • • ${section.accountLastFour}` : ""}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Period:{segment(section.periodStart)} →{" "}
                    {segment(section.periodEnd)} ·
                    {section.lines.length} line{section.lines.length === 1 ? "" : "s"}
                  </p>
                  {(section.openingBalance !== null || section.closingBalance !== null) && (
                    <p className="text-xs text-muted-foreground">
                      Opening {moneyOrNull(section.openingBalance)} · Closing {moneyOrNull(
                        section.closingBalance,
                      )}
                    </p>
                  )}
                </div>
                <label className="flex items-center gap-2">
                  <span className="text-sm text-muted-foreground">Post to account</span>
                  <select
                    className="rounded border px-2 py-1 text-sm"
                    value={sectionAccountIds[section.sectionId] ?? ""}
                    onChange={(e) =>
                      setSectionAccountIds((ids) => ({
                        ...ids,
                        [section.sectionId]: e.target.value || null,
                      }))
                    }
                  >
                    <option value="">Select…</option>
                    {accounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}{a.lastFourDigits ? ` •••• ${a.lastFourDigits}` : ""} ({a.type})
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              {section.warnings.length > 0 && (
                <ul className="text-xs text-destructive list-disc list-inside space-y-1 mt-1">
                  {section.warnings.map((w, i) => (
                    <li key={i}>{w}</li>
                  ))}
                </ul>
              )}
              <ul className="space-y-1 text-sm">
                {section.lines.map((line, i) => (
                  <li key={i} className="rounded border p-1">
                    {line.localDate} {line.description} {line.isCredit ? "credit" : "debit"} {formatPaise(
                      line.amountMinor,
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))}
          <details className="text-xs mt-2">
            <summary>Rejected/noise/ambiguous</summary>
            <pre className="overflow-auto">{JSON.stringify(document.rejected, null, 2)}</pre>
          </details>
          <Button
            disabled={
              !ctx ||
              reviewBusy ||
              (document.sections.length > 1 &&
                document.sections.some((s) => !sectionAccountIds[s.sectionId]))
            }
            onClick={() => void createCandidates()}
          >
            Prepare entries for review
          </Button>
          {rememberedMapping && ctx && document && hasEvidence({
            institution: institution.trim() || null,
            accountType: "bank",
            lastFourDigits: document.facts.accountLastFour ?? null,
          }) && (
            <div className="mt-2 rounded border p-2 bg-muted text-sm">
              <p className="font-semibold">Remembered account mapping</p>
              <p>
                {rememberedMapping.institution} • {rememberedMapping.lastFourDigits} →{" "}
                {rememberedMapping.targetAccountId}
              </p>
              <label className="flex items-center gap-2 mt-1">
                <input
                  type="checkbox"
                  checked={rememberMapping}
                  onChange={(e) => setRememberMapping(e.target.checked)}
                  disabled={mappingBusy}
                />
                Remember this account for future statements from {institution}
              </label>
              {mappingConflict && rememberMapping && (
                <button
                  className="text-sm underline mt-1"
                  onClick={() => void correctImportMapping(rememberedMapping.targetAccountId)}
                >
                  Correct mapping to selected account
                </button>
              )}
              {mappingMessage && <p className="text-xs mt-1">{mappingMessage}</p>}
            </div>
          )}
        </div>
      ) : null}
      <div className="flex items-center justify-between border-t pt-4">
        <h2 className="font-semibold">Review queue</h2>
        <Button
          variant="outline"
          size="sm"
          disabled={reviewBusy}
          onClick={() => refresh((v) => v + 1)}
        >
          Refresh queue
        </Button>
      </div>
      {!candidates.length && (
        <p className="text-sm text-muted-foreground">No entries awaiting review.</p>
      )}
      {candidates.length > 0 ? (
        <div className="space-y-2">
          {candidates.map((c) => (
            <div
              key={c.id}
              className="flex flex-wrap justify-between gap-2 rounded border p-2 text-sm"
            >
              <CandidateSummary payload={c.payload} />
              <span>
                <EditButton label="Edit in transaction review" href={`/flow/new/?mode=statement`} />{" "}
                {requiresConfirmation.includes(c.id) && (
                  <label className="mr-2">
                    <input
                      type="checkbox"
                      className="mr-1"
                      disabled={reviewBusy}
                      checked={confirmedSeparate === c.id}
                      onChange={(e) => setConfirmedSeparate(e.target.checked ? c.id : null)}
                    />
                    Import separately from possible ledger match
                  </label>
                )}
                <button
                  className="underline"
                  disabled={
                    reviewBusy ||
                    (requiresConfirmation.includes(c.id) && confirmedSeparate !== c.id)
                  }
                  onClick={() => void accept(c)}
                >
                  Confirm entry
                </button>
              </span>
            </div>
          ))}
          <Button disabled={reviewBusy} onClick={() => void acceptAll()}>
            Confirm and import all reviewed entries
          </Button>
          <p className="text-xs">
            Entries that need an account or category must be edited before import.
          </p>
        </div>
      ) : null}
      <p>
        <Link className="underline" href="/flow/new/?mode=statement">
          Manual transaction review
        </Link>
      </p>
    </section>
  );
}

function CandidateSummary({ payload }: { payload: unknown }) {
  const p: Record<string, unknown> =
    payload && typeof payload === "object" ? Object.fromEntries(Object.entries(payload)) : {};
  return (
    <div className="min-w-0">
      <strong>{String(p.merchantName || p.note || "Statement entry")}</strong>
      <p className="text-xs text-muted-foreground">
        {String(p.localDate ?? "")} · {String(p.type ?? "")} ·{" "}
        {typeof p.amountMinor === "number" ? formatPaise(p.amountMinor) : "Amount needs review"}
      </p>
      <details className="text-xs">
        <summary>Source details</summary>
        <pre className="break-all whitespace-pre-wrap">{JSON.stringify(payload, null, 2)}</pre>
      </details>
    </div>
  );
}

function segment(value: string | null | undefined): string {
  return value ?? "—";
}
function moneyOrNull(value: number | null | undefined): string | null {
  return value === null || value === undefined ? null : formatPaise(value);
}
