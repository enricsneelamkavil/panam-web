"use client";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { EditButton } from "@/components/ui/icon-action-button";
import { extractPdfWithOcr, type PdfTextResult } from "@/data/pdf";
import { secretsService } from "@/data/secrets/aes";
import { runUnitOfWork } from "@/data/repositories/unit-of-work";
import { importCandidatesRepository } from "@/data/repositories/import-candidates";
import {
  applyConfirmedCandidate,
  applyConfirmedCandidates,
  PossibleStatementMatchError,
} from "@/data/repositories/import-apply";
import { prepareStatementCandidates } from "@/data/repositories/statement-candidates";
import type { ImportCandidate } from "@/domain/models/supporting";
import { formatPaise } from "@/domain/money";
import { parseStatementText, type StatementParseResult } from "@/domain/import/statementParser";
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
  const [parsed, setParsed] = useState<StatementParseResult | null>(null);
  const [raw, setRaw] = useState("");
  const [password, setPassword] = useState("");
  const [rememberPassword, setRememberPassword] = useState(false);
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
      const result = parseStatementText(extracted.text, context.transactions, context.accounts);
      setParsed(result);
      setStatus(extracted.hasExtractableText ? "ready" : "noExtractableText");
      if (rememberPassword && password) {
        await runUnitOfWork(ctx, (uow) =>
          secretsService(uow.ctx).set({
            kind: "pdfStatement",
            refId: selected.name,
            plaintext: password,
          }),
        );
        setRememberPassword(false);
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
      setParsed(parseStatementText(text, t, a)),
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
    if (!ctx || !parsed) return;
    await runReviewAction(async () => {
      const { possibleMatches } = await prepareStatementCandidates(ctx, parsed.lines, source);
      refresh((value) => value + 1);
      setMessage(
        `Prepared ${parsed.lines.length} entries for review. Possible ledger matches: ${possibleMatches}.`,
      );
    });
  }

  async function accept(candidate: ImportCandidate) {
    if (!ctx) return;
    await runReviewAction(async () => {
      try {
        const result = await applyConfirmedCandidate(
          ctx,
          candidate,
          {},
          {
            confirmSeparateStatementEntry: confirmedSeparate === candidate.id,
          },
        );
        setConfirmedSeparate(null);
        setRequiresConfirmation((ids) => ids.filter((id) => id !== candidate.id));
        setCandidates((old) => old.filter((entry) => entry.id !== candidate.id));
        setMessage(result.alreadyImported ? "Entry was already imported." : "Entry imported.");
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
      {parsed ? (
        <div className="space-y-3">
          <p className="text-sm">
            Period {parsed.statementPeriod?.start ?? "—"} →{" "}
            {parsed.statementPeriod?.endExclusive ?? "—"}; last4 {parsed.lastFourDigits ?? "—"};
            possible matches {parsed.reconciliation.matchedCount}; unmatched{" "}
            {parsed.reconciliation.unmatched.length}; duplicates removed {parsed.duplicatesRemoved};
            rejected {parsed.rejected.length}.
          </p>
          <ul className="space-y-1 text-sm">
            {parsed.lines.map((line, i) => (
              <li key={i} className="rounded border p-2">
                {line.localDate} {line.description} {line.isCredit ? "credit" : "debit"}{" "}
                {formatPaise(line.amountMinor)} {line.lastFourDigits ?? ""}
              </li>
            ))}
          </ul>
          <details className="text-xs">
            <summary>Rejected/noise/ambiguous</summary>
            <pre className="overflow-auto">{JSON.stringify(parsed.rejected, null, 2)}</pre>
          </details>
          <Button disabled={!ctx || reviewBusy} onClick={() => void createCandidates()}>
            Prepare entries for review
          </Button>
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
