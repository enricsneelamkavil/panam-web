"use client";
import { hostedFetch } from "@/lib/hosted-integrations";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { EditButton } from "@/components/ui/icon-action-button";
import { extractPdfWithOcr, isPasswordError, type PdfTextResult } from "@/data/pdf";
import { secretsService } from "@/data/secrets/aes";
import { importCandidatesRepository } from "@/data/repositories/import-candidates";
import {
  applyConfirmedCandidate,
  applyConfirmedCandidates,
  PossibleStatementMatchError,
} from "@/data/repositories/import-apply";
import type { Account, Category } from "@/domain/models/entities";
import { parseSmartSuggestion } from "@/domain/import/transactionParser";
import { categoriesRepository } from "@/data/repositories/categories";
import { prepareLocalStatementSection } from "@/data/repositories/statement-candidates";
import type { ImportCandidate } from "@/domain/models/supporting";
import { formatPaise } from "@/domain/money";
import {
  parseStatementDocument,
  type ParsedStatementDocument,
} from "@/domain/import/statementDocument";
import { accountsRepository } from "@/data/repositories/accounts";
import { sha256 } from "@/data/cloud/migration";
import { statementSourceSubmittedEvent } from "@/lib/statement-review";
import { transactionsRepository } from "@/data/repositories/transactions";
import { isDownloadedWorkspace } from "@/data/repositories/cloud-workspace";
import { isCloudDatabase } from "@/data/repositories/sync-outbox";
import { useRepoContext } from "@/state/use-repo-context";

/** Largest PDF the authenticated source endpoint accepts (mirrors backend limit). */
const MAX_PDF_BRIDGE_BYTES = 4 * 1024 * 1024;

export function StatementImportScreen({
  title = "Bank/card statement import",
  source = "statement",
  session,
  onSessionsChange,
}: {
  title?: string;
  source?: string;
  /** Authenticated cloud session, when present. */
  session?: { ownerId: string; guest: boolean } | null;
  /** Notifies the parent (Financial Imports) of the current local document sessions so
   *  local-device import history can be surfaced alongside authenticated history. */
  onSessionsChange?: (sessions: DocumentSession[]) => void;
}) {
  const ctx = useRepoContext();
  const cloudSession = session ?? null;
  const localApproval = Boolean(ctx && !isCloudDatabase(ctx.db));
  const authenticated = Boolean(
    ctx && cloudSession && !cloudSession.guest && isDownloadedWorkspace(ctx, cloudSession.ownerId),
  );
  // One independent lifecycle session per selected PDF. A batch is an orchestration
  // layer only: every document keeps its own identity, extraction state, password
  // state and account selection, and posts through the existing per-document
  // review boundary. The batch itself is never a financial approval authority.
  const [sessions, setSessions] = useState<DocumentSession[]>([]);
  // Surface local-device document sessions as transient local import history.
  // These sessions do not survive reload (File objects and in-flight extraction
  // are not persisted); persisted review candidates are recovered separately by
  // the local review queue.
  useEffect(() => {
    onSessionsChange?.(sessions);
  }, [sessions, onSessionsChange]);
  const [batchStatus, setBatchStatus] = useState<"idle" | "processing">("idle");
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  // FI2.6: institution is advisory only; account selection stays explicit per section.
  const [institution, setInstitution] = useState("");
  const [candidates, setCandidates] = useState<ImportCandidate[]>([]);
  const [requiresConfirmation, setRequiresConfirmation] = useState<string[]>([]);
  const [confirmedSeparate, setConfirmedSeparate] = useState<string | null>(null);
  const [queueRevision, setQueueRevision] = useState(0);
  /** Authenticated submission state keyed by local document session id. */
  const [submission, setSubmission] = useState<Record<
    string,
    { status: "pending" | "done" | "failed"; statementId: string | undefined; error?: string }
  >>({});
  const reviewLock = useRef(false);
  const [reviewBusy, setReviewBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!ctx) return;
    let active = true;
    const repository = importCandidatesRepository(ctx);
    const rows = localApproval ? repository.list() : repository.listStatementCandidates();
    rows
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
  }, [ctx, localApproval, queueRevision]);

  useEffect(() => {
    if (!ctx) return;
    let active = true;
    void Promise.all([accountsRepository(ctx).list(), categoriesRepository(ctx).list()])
      .then(([accounts, categories]) => {
        if (!active) return;
        setAccounts(
          accounts.filter((account) => account.type === "bank" || account.type === "creditCard"),
        );
        setCategories(categories);
      })
      .catch(() => {
        if (active) setError("Could not load accounts and categories.");
      });
    return () => {
      active = false;
    };
  }, [ctx]);

  async function loadContext() {
    if (!ctx) return { accounts: [], categories: [], transactions: [] };
    const [a, t] = await Promise.all([
      accountsRepository(ctx).list(),
      transactionsRepository(ctx).list(),
    ]);
    return { accounts: a, transactions: t };
  }

  function setSession(id: string, changes: Partial<DocumentSession>) {
    setSessions((prev) =>
      prev.map((session) => (session.id === id ? { ...session, ...changes } : session)),
    );
  }

  /** Saved passwords scoped to this document's filename (existing owner/source scope). */
  async function documentPasswords(file: File): Promise<(string | undefined)[]> {
    if (!ctx) return [undefined];
    const saved = await secretsService(ctx).listByKind("pdfStatement");
    const found: string[] = [];
    for (const record of saved) {
      const value = await secretsService(ctx).get(record.id);
      if (
        value.ok &&
        (!record.refId ||
          file.name.includes(record.refId) ||
          file.name === record.refId)
      ) {
        found.push(value.value);
      }
    }
    // Try saved credentials first, then no password (unprotected PDF). Last wins is
    // the first successful unlock; undefined is tried last for unprotected files.
    return [...new Set(found), undefined];
  }

  async function processFile(session: DocumentSession, userPassword?: string) {
    if (!ctx) return;
    const bytes = new Uint8Array(await session.file.arrayBuffer());
    const passwords = userPassword !== undefined ? [userPassword] : await documentPasswords(session.file);
    let extracted: PdfTextResult | null = null;
    // Track whether any attempt failed for an actual password reason. Extraction
    // or OCR failures (e.g. a scan whose OCR cannot initialize) must not be
    // reported as "password required".
    for (const password of passwords) {
      try {
        extracted = await extractPdfWithOcr(bytes, password);
        break;
      } catch (err) {
        if (isPasswordError(err)) {
          // Wrong / missing password: try the next credential.
          continue;
        }
        setSession(session.id, {
          status: "failed",
          error: err instanceof Error ? err.message : String(err),
          passwordTried: true,
        });
        return;
      }
    }
    if (!extracted) {
      if (userPassword === undefined) {
        setSession(session.id, {
          status: "passwordRequired",
          error: "This PDF is password-protected and no saved credential unlocked it.",
        });
        return;
      }
      setSession(session.id, {
        status: "failed",
        error: "The supplied password did not unlock this PDF.",
      });
      return;
    }
    const context = await loadContext();
    const result = parseStatementDocument(extracted.text, context.transactions, context.accounts);
    const digest = await sha256(
      new TextEncoder().encode(extracted.text.replace(/\r\n/g, "\n").trim()),
    );
    setSession(session.id, {
      pdf: extracted,
      raw: extracted.text,
      document: result,
      documentDigest: digest,
      status: extracted.hasExtractableText ? "ready" : "noExtractableText",
      error: null,
      passwordTried: true,
      message: extracted.hasExtractableText
        ? `${extracted.pageCount} pages; ${result.lines.length} candidate lines; ${result.rejected.length} rejected`
        : "No readable text found after OCR.",
    });
    if (userPassword) {
      setSession(session.id, { password: userPassword });
    }
    const ocrSummary =
      extracted.ocrUsed
        ? `; OCR on ${extracted.ocrPages.length}/${extracted.imageOnlyPages.length} image-only page(s)${
            extracted.imageOnlyPages.length > extracted.ocrPages.length
              ? ` (${extracted.imageOnlyPages.length - extracted.ocrPages.length} page(s) beyond the OCR cap, not processed)`
              : ""
          }`
        : "";
    setMessage(
      `${session.file.name}: ${extracted.pageCount} pages; ${result.lines.length} lines${
        result.unattributed.length ? `; ${result.unattributed.length} unattributed` : ""
      }${ocrSummary}`,
    );
  }

  async function addFiles(fileList: FileList | null) {
    if (!fileList?.length) return;
    // Authoritative document identity is the SHA-256 digest of the original file
    // bytes. Filename + size alone cannot distinguish distinct documents (same
    // name/size, different content) nor recognize duplicate content under a
    // different filename. Digest each candidate up front; an unreadable file is
    // skipped without discarding unrelated documents.
    const incoming: { file: File; digest: string }[] = [];
    for (const file of Array.from(fileList)) {
      let digest: string;
      try {
        digest = await sha256(new Uint8Array(await file.arrayBuffer()));
      } catch {
        continue;
      }
      incoming.push({ file, digest });
    }
    if (!incoming.length) return;
    const added: DocumentSession[] = [];
    for (const { file, digest } of incoming) {
      const duplicate =
        sessions.find((session) => session.contentDigest === digest) ||
        added.find((session) => session.contentDigest === digest);
      if (duplicate) continue;
      added.push({
        id: `${digest.slice(0, 16)}-${crypto.randomUUID()}`,
        file,
        status: "idle",
        error: null,
        message: null,
        pdf: null,
        document: null,
        raw: "",
        contentDigest: digest,
        documentDigest: undefined,
        sectionAccountIds: {},
        password: "",
        passwordTried: false,
      });
    }
    if (!added.length) return;
    setSessions((prev) => [...prev, ...added]);
    await processBatch(added);
  }

  /** Bounded orchestration: extract one document at a time so a large batch cannot
   *  exhaust memory or CPU, and one locked document never blocks its siblings. */
  async function processBatch(queue: DocumentSession[]) {
    setBatchStatus("processing");
    for (const session of queue) {
      await processFile(session);
    }
    setBatchStatus("idle");
  }

  async function retryFile(session: DocumentSession) {
    setSession(session.id, {
      status: "idle",
      error: null,
      message: null,
      document: null,
      pdf: null,
      raw: "",
      sectionAccountIds: {},
      passwordTried: false,
    });
    await processFile(session);
  }

  async function unlockFile(session: DocumentSession, password: string) {
    if (!password) return;
    await processFile(session, password);
  }

  /** Explicit, one-off transfer of a locally extracted document into the
   *  authenticated Financial Imports review workflow. Reuses the existing
   *  authorized upload endpoint, which establishes original-byte identity from
   *  the uploaded bytes (SHA-256), dedups identical documents, and never posts
   *  a financial transaction. Requires an authenticated workspace; never runs
   *  on sign-in alone and transfers no passwords or vault credentials. */
  async function submitToAuthenticatedReview(docSession: DocumentSession) {
    if (!authenticated) {
      setSubmission((prev) => ({
        ...prev,
        [docSession.id]: {
          status: "failed",
          statementId: undefined,
          error: "Open your authenticated cloud workspace before submitting.",
        },
      }));
      return;
    }
    if (!docSession.file || docSession.status !== "ready") return;
    if (docSession.file.size > MAX_PDF_BRIDGE_BYTES) {
      setSubmission((prev) => ({
        ...prev,
        [docSession.id]: {
          status: "failed",
          statementId: undefined,
          error: "PDF exceeds 4 MiB.",
        },
      }));
      return;
    }
    setSubmission((prev) => ({
      ...prev,
      [docSession.id]: { status: "pending", statementId: undefined },
    }));
    try {
      const form = new FormData();
      form.append("file", docSession.file, docSession.file.name);
      const response = await hostedFetch("/api/financial-imports/statements/source", {
        method: "POST",
        headers: { "X-Panam-Workspace-Owner": cloudSession!.ownerId },
        body: form,
      });
      const body = (await response.json().catch(() => null)) as {
        id?: string;
        duplicate?: boolean;
        sourceRemoved?: boolean;
        filename?: string;
        error?: string;
      } | null;
      if (!response.ok) throw new Error(body?.error ?? "Could not submit to authenticated review.");
      if (!body?.id) throw new Error("Submission could not be confirmed. Retry with this PDF.");
      setSubmission((prev) => ({
        ...prev,
        [docSession.id]: {
          status: "done",
          statementId: body.id,
        },
      }));
      setMessage(
        body.sourceRemoved
          ? "This source was removed. Use Restore source in its authenticated review when available."
          : body.duplicate
          ? `${docSession.file.name} is already available in your authenticated reviews.`
          : `Submitted ${docSession.file.name} to authenticated review.`,
      );
      window.dispatchEvent(new CustomEvent(statementSourceSubmittedEvent, { detail: cloudSession!.ownerId }));
    } catch (error) {
      setSubmission((prev) => ({
        ...prev,
        [docSession.id]: {
          status: "failed",
          statementId: undefined,
          error: error instanceof Error ? error.message : "Submission failed. Try again.",
        },
      }));
    }
  }

  async function prepareDocumentSection(
    session: DocumentSession,
    section: ParsedStatementDocument["sections"][number],
    accountId: string | null,
  ) {
    // Authoritative cross-document identity is the SHA-256 of the ORIGINAL FILE BYTES
    // (session.contentDigest, set when the file was added), not the SHA-256 of the
    // extracted text (session.documentDigest). Two distinct PDFs that happen to yield
    // identical extracted text must keep distinct source identity and distinct review
    // fingerprints; extracted-text identity must never silently suppress a document.
    if (
      !ctx ||
      !session.document ||
      !session.contentDigest ||
      session.pdf?.incomplete ||
      !accountId
    )
      return;
    const parsedDocument = session.document;
    const contentDigest = session.contentDigest;
    const run = async () => {
      const { created, possibleMatches } = await prepareLocalStatementSection(
        ctx,
        parsedDocument,
        section.sectionId,
        source,
        contentDigest,
        accountId,
        session.documentDigest,
      );
      setSession(session.id, {
        message: `Prepared ${created.length} entries for section ${section.sectionId}. Possible ledger matches: ${possibleMatches}.`,
      });
      setQueueRevision((value) => value + 1);
    };
    if (reviewLock.current) return;
    reviewLock.current = true;
    setReviewBusy(true);
    try {
      await run();
    } catch (err) {
      setSession(session.id, {
        error: err instanceof Error ? err.message : "Could not prepare this section.",
      });
    } finally {
      reviewLock.current = false;
      setReviewBusy(false);
    }
  }

  async function accept(candidate: ImportCandidate) {
    if (!ctx || !localApproval) return;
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
    if (!ctx || !localApproval) return;
    await runReviewAction(async () => {
      const ready = candidates.filter((candidate) => {
        const draft = parseSmartSuggestion(candidate.payload);
        return !draft?.sectionId || Boolean(draft.sectionTargetAccountId && draft.categoryId);
      });
      const result = await applyConfirmedCandidates(ctx, ready);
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

  async function runReviewAction(action: () => Promise<void>) {
    if (reviewLock.current) return;
    reviewLock.current = true;
    setReviewBusy(true);
    setError(null);
    setMessage(null);
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not complete the review action.");
    } finally {
      reviewLock.current = false;
      setReviewBusy(false);
    }
  }


  return (
    <section id="local-review" className="w-full space-y-4">
      <h2 className="text-lg font-semibold">{title}</h2>
      <p className="text-sm text-muted-foreground">
        Select one or more PDFs. Each document is extracted, unlocked and reviewed
        independently; one problem document never blocks its siblings.
      </p>
      {ctx && !localApproval && (
        <p className="text-sm text-muted-foreground">
          Drafts remain available offline. Approve cloud statements in authenticated review when online.
        </p>
      )}
      {localApproval && cloudSession && !cloudSession.guest && (
        <p className="text-sm text-muted-foreground">
          You are reviewing the local workspace. To submit a PDF for cloud review, open your cloud
          workspace and select the original file there.
        </p>
      )}
      {message ? <p role="status">{message}</p> : null}
      {error ? <p role="alert">{error}</p> : null}
      <label className="block">
        PDF statements
        <input
          type="file"
          className="block max-w-full text-sm"
          accept="application/pdf"
          multiple
          onChange={(e) => void addFiles(e.target.files)}
        />
      </label>
      {batchStatus === "processing" && (
        <p className="text-xs text-muted-foreground">Processing documents one at a time…</p>
      )}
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
          value=""
          onChange={() => {}}
          aria-label="PDF password (entered per locked document below)"
          autoComplete="off"
          disabled
          placeholder="Enter per-document passwords below"
        />
      </div>
      {sessions.length > 0 && (
        <div className="border rounded p-3 space-y-3">
          <h3 className="text-sm font-semibold">Documents</h3>
          {sessions.map((session) => (
            <DocumentCard
              key={session.id}
              session={session}
              accounts={accounts}
              authenticated={authenticated}
              submission={submission}
              onRetry={() => void retryFile(session)}
              onUnlock={(password) => void unlockFile(session, password)}
              onPrepareSection={prepareDocumentSection}
              onSubmitToAuthenticated={() => void submitToAuthenticatedReview(session)}
            />
          ))}
        </div>
      )}
      <div className="flex items-center justify-between border-t pt-4">
        <h2 className="font-semibold">Review queue</h2>
        <Button
          variant="outline"
          size="sm"
          disabled={reviewBusy}
          onClick={() => setQueueRevision((v) => v + 1)}
        >
          Refresh queue
        </Button>
      </div>
      {!candidates.length && (
        <p className="text-sm text-muted-foreground">No entries awaiting review.</p>
      )}
      {candidates.length > 0 ? (
        <div className="space-y-2">
          {candidates.map((c) => {
            const draft = parseSmartSuggestion(c.payload);
            const target = accounts.find((account) => account.id === draft?.sectionTargetAccountId);
            return (
              <div
                key={c.id}
                className="flex flex-wrap justify-between gap-2 rounded border p-2 text-sm"
              >
                <CandidateSummary payload={c.payload} />
                <span>
                  {draft?.sectionTargetAccountId ? (
                    <label className="flex items-center gap-2">
                      <span>{target?.name ?? "Account unavailable"} · Category</span>
                      <select
                        aria-label="Statement entry category"
                        className="rounded border p-1"
                        disabled={reviewBusy}
                        value={draft.categoryId ?? ""}
                        onChange={(event) => {
                          const categoryId = event.target.value;
                          if (!ctx || !categoryId) return;
                          void runReviewAction(async () => {
                            const updated = await importCandidatesRepository(
                              ctx,
                            ).setStatementCategory(c.id, categoryId);
                            setCandidates((previous) =>
                              previous.map((candidate) =>
                                candidate.id === c.id ? updated : candidate,
                              ),
                            );
                          });
                        }}
                      >
                        <option value="">Select…</option>
                        {categories.map((category) => (
                          <option key={category.id} value={category.id}>
                            {category.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  ) : draft?.sectionId ? (
                    <p className="text-xs">
                      Prepare this section again to assign its target account.
                    </p>
                  ) : localApproval ? (
                    <EditButton
                      label="Edit in transaction review"
                      href="/flow/new/?mode=statement"
                    />
                  ) : null}
                  {localApproval && requiresConfirmation.includes(c.id) && (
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
                  {localApproval && <button
                    className="underline"
                    disabled={
                      reviewBusy ||
                      Boolean(
                        draft?.sectionId && (!draft.sectionTargetAccountId || !draft.categoryId),
                      ) ||
                      (requiresConfirmation.includes(c.id) && confirmedSeparate !== c.id)
                    }
                    onClick={() => void accept(c)}
                  >
                    Confirm entry
                  </button>}
                </span>
              </div>
            );
          })}
          {localApproval && (
            <>
              <Button disabled={reviewBusy} onClick={() => void acceptAll()}>
                Confirm and import all reviewed entries
              </Button>
              <p className="text-xs">
                Entries that need an account or category must be edited before import.
              </p>
            </>
          )}
        </div>
      ) : null}
      {localApproval && (
        <p>
          <Link className="underline" href="/flow/new/?mode=statement">
            Manual transaction review
          </Link>
        </p>
      )}
    </section>
  );
}

export interface DocumentSession {
  id: string;
  file: File;
  status: "idle" | "processing" | "ready" | "noExtractableText" | "passwordRequired" | "failed";
  error: string | null;
  message: string | null;
  pdf: PdfTextResult | null;
  document: ParsedStatementDocument | null;
  raw: string;
  /** SHA-256 digest of the original file bytes; authoritative document identity. */
  contentDigest: string | undefined;
  documentDigest: string | undefined;
  sectionAccountIds: Record<string, string | null>;
  password: string;
  passwordTried: boolean;
}

interface DocumentCardProps {
  session: DocumentSession;
  accounts: Account[];
  authenticated: boolean;
  submission: Record<string, { status: "pending" | "done" | "failed"; statementId: string | undefined; error?: string }>;
  onRetry: () => void;
  onUnlock: (password: string) => void;
  onPrepareSection: (
    session: DocumentSession,
    section: NonNullable<DocumentSession["document"]>["sections"][number],
    accountId: string | null,
  ) => void;
  onSubmitToAuthenticated: () => void;
}

function DocumentCard({
  session,
  accounts,
  authenticated,
  submission,
  onRetry,
  onUnlock,
  onPrepareSection,
  onSubmitToAuthenticated,
}: DocumentCardProps) {
  const [sectionAccountIds, setSectionAccountIds] = useState<Record<string, string | null>>(
    () => session.sectionAccountIds,
  );
  const [password, setPassword] = useState("");

  const parsedDocument = session.document;

  return (
    <div className="rounded border p-3 space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="font-semibold">{session.file.name}</p>
          <p className="text-xs text-muted-foreground">
            {session.file.size} bytes · {documentStatusLabel(session.status)}
          </p>
        </div>
        <button
          className="underline text-xs"
          disabled={session.status === "processing"}
          onClick={onRetry}
        >
          {session.status === "processing" ? "Extracting…" : "Retry"}
        </button>
      </div>

      {session.status === "ready" && authenticated && (
        <div className="rounded border border-blue-500/40 bg-blue-50 p-3 space-y-2 text-sm">
          <p className="font-medium text-blue-900">Submit to authenticated review</p>
          <p className="text-blue-700 text-xs">
            Uploads the original PDF for independent server extraction, which may differ from browser
            OCR. The upload carries the PDF only. Select the original PDF again after reloading.
            Protected PDFs may need to be unlocked separately in authenticated review. Posting requires
            explicit approval there.
          </p>
          {submission[session.id]?.status === "pending" ? (
            <p className="text-xs text-muted-foreground">Submitting to authenticated review…</p>
          ) : submission[session.id]?.status === "done" ? (
            <p className="text-xs text-emerald-700">
              Submitted to authenticated review. Open Statement review below to read or unlock the source.
            </p>
          ) : submission[session.id]?.status === "failed" ? (
            <>
              <p className="text-xs text-destructive">{submission[session.id]?.error}</p>
              <Button size="sm" onClick={() => void onSubmitToAuthenticated()}>
                Retry submission
              </Button>
            </>
          ) : (
            <Button size="sm" onClick={() => void onSubmitToAuthenticated()}>
              Submit to authenticated review
            </Button>
          )}
        </div>
      )}

      {session.status === "passwordRequired" && (
        <div className="rounded border border-amber-500/50 bg-amber-50 p-3 space-y-2 text-sm">
          <p className="font-medium text-amber-900">Password required</p>
          <p className="text-amber-700">{session.error}</p>
          <div className="grid gap-2 sm:grid-cols-2">
            <input
              className="rounded border px-2 py-1"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              aria-label={`Password for ${session.file.name}`}
              autoComplete="off"
              placeholder="PDF password"
            />
          </div>
          <Button size="sm" onClick={() => void onUnlock(password)}>
            Unlock this document
          </Button>
        </div>
      )}

      {session.status === "failed" && (
        <div className="rounded border border-destructive/50 bg-destructive/50 p-3 space-y-2 text-sm">
          <p className="font-medium text-destructive">Failed</p>
          <p className="text-destructive">{session.error}</p>
          <Button size="sm" onClick={onRetry}>
            Retry extraction
          </Button>
        </div>
      )}

      {(session.status === "ready" || session.status === "noExtractableText") && parsedDocument && (
        <div className="space-y-2">
          <p className="text-sm">
            {parsedDocument.sections.length} section{
              parsedDocument.sections.length === 1 ? "" : "s"
            } detected ·
            {parsedDocument.lines.length} extracted line ·
            {parsedDocument.unattributed.length} unattributed row{
              parsedDocument.unattributed.length === 1 ? "" : "s"
            }
          </p>
          {session.pdf?.incomplete && (
            <p role="alert" className="text-sm text-destructive">
              Some pages could not be fully extracted. Use a complete copy to prepare entries.
            </p>
          )}
          {parsedDocument.unattributed.length > 0 && (
            <div className="mt-2 rounded border border-amber-500/50 bg-amber-50 p-2 text-sm">
              <p className="font-medium text-amber-900">Unattributed rows (cannot be posted)</p>
              <p className="text-amber-700 text-xs">
                These rows fall outside every detected account section and remain unresolved.
              </p>
            </div>
          )}
          {parsedDocument.sections.map((section) => (
            <div key={section.sectionId} className="mt-2 rounded border p-2 space-y-2 text-sm">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <p className="font-medium">
                    {section.institution ?? "Unknown institution"}
                    {section.accountLastFour ? ` •••• ${section.accountLastFour}` : ""}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {section.lines.length} line{section.lines.length === 1 ? "" : "s"}
                    {section.warnings.length ? ` · ${section.warnings.length} warning(s)` : ""}
                  </p>
                </div>
                <label className="flex items-center gap-2">
                  <span className="text-xs text-muted-foreground">Post to account</span>
                  <select
                    className="rounded border px-2 py-1 text-xs"
                    value={sectionAccountIds[section.sectionId] ?? ""}
                    onChange={(e) =>
                      setSectionAccountIds((ids) => ({ ...ids, [section.sectionId]: e.target.value || null }))
                    }
                  >
                    <option value="">Select…</option>
                    {accounts
                      .filter((a) => !section.instrument || a.type === section.instrument)
                      .map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name}
                          {a.lastFourDigits ? ` •••• ${a.lastFourDigits}` : ""} ({a.type})
                        </option>
                      ))}
                  </select>
                </label>
              </div>
              {section.warnings.map((w, i) => (
                <p key={i} className="text-xs text-destructive">{w}</p>
              ))}
              <ul className="space-y-1 text-xs">
                {section.lines.slice(0, 8).map((line, i) => (
                  <li key={i} className="rounded border p-1">
                    {line.localDate} {line.description} {line.isCredit ? "credit" : "debit"} {formatPaise(line.amountMinor)}
                  </li>
                ))}
                {section.lines.length > 8 && <li className="text-xs text-muted-foreground">… and {section.lines.length - 8} more</li>}
              </ul>
              <Button
                size="sm"
                disabled={
                  session.pdf?.incomplete ||
                  !sectionAccountIds[section.sectionId] ||
                  !section.boundaryReliable ||
                  !section.lines.length
                }
                onClick={() =>
                  void onPrepareSection(
                    session,
                    section,
                    sectionAccountIds[section.sectionId] ?? null,
                  )
                }
              >
                Prepare section for review
              </Button>
            </div>
          ))}
        </div>
      )}
    </div>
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

function documentStatusLabel(status: DocumentSession["status"]) {
  switch (status) {
    case "idle":
      return "Queued";
    case "processing":
      return "Extracting…";
    case "ready":
      return "Ready for review";
    case "noExtractableText":
      return "No readable text";
    case "passwordRequired":
      return "Password required";
    case "failed":
      return "Failed";
  }
}
