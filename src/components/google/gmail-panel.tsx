"use client";
import { PageHeader } from "../ui/finance";
import Link from "next/link";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { extractPdfWithOcr } from "@/data/pdf";
import { importCandidatesRepository } from "@/data/repositories/import-candidates";
import { jobRunsRepository } from "@/data/repositories/job-runs";
import { accountsRepository } from "@/data/repositories/accounts";
import { transactionsRepository } from "@/data/repositories/transactions";
import { runUnitOfWork } from "@/data/repositories/unit-of-work";
import { secretsService } from "@/data/secrets/aes";
import {
  extractGmailAttachments,
  getGmailAttachment,
  getGmailMessage,
  gmailQuery,
  listGmailMessages,
  type GmailAttachment,
  type GmailMessageSummary,
} from "@/integrations/google-api";
import { parseStatementText } from "@/domain/import/statementParser";
import { newId } from "@/lib/ids";
import { GoogleConnectionPanel, GOOGLE_GMAIL_SCOPE } from "./google-connection-panel";
import { useRepoContext } from "@/state/use-repo-context";
export function GmailPanel({
  mode = "transaction",
  senderTerms = "",
}: {
  mode?: "transaction" | "statement" | "demat";
  senderTerms?: string;
}) {
  const ctx = useRepoContext();
  const [sender, setSender] = useState(senderTerms);
  const [newerThan, setNewerThan] = useState(mode === "statement" ? "6m" : "30d");
  const [, setMessages] = useState<GmailMessageSummary[]>([]);
  const [attachments, setAttachments] = useState<GmailAttachment[]>([]);
  const [status, setStatus] = useState("idle");
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [last, setLast] = useState<number>();
  useEffect(() => {
    if (!ctx || mode !== "transaction") return;
    let active = true;
    jobRunsRepository(ctx)
      .get("autoEmailFetch")
      .then((job) => {
        if (active) setLast(job?.lastRunAt);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [ctx, mode]);
  async function fetch() {
    if (!ctx) return;
    setStatus("fetching");
    setError(null);
    try {
      const terms = sender.split(/\r?\n/).filter(Boolean);
      const query = gmailQuery({
        senderTerms: terms,
        newerThan,
        hasAttachment: mode !== "transaction",
        transaction: mode === "transaction",
        statement: mode === "statement",
      });
      const list = await listGmailMessages(ctx, query);
      setMessages(list);
      const full = await Promise.all(list.map((m) => getGmailMessage(ctx, m.id)));
      setAttachments(
        full.flatMap((message, index) => extractGmailAttachments(message, list[index]?.id ?? "")),
      );
      setStatus(`Retrieved ${list.length} messages`);
      setLast(Date.now());
    } catch (e) {
      setStatus("error");
      setError(
        e instanceof Error
          ? e.message
          : "Gmail read-only fetch failed; no auto-save; no token shown.",
      );
    }
  }
  async function processAttachment(attachment: GmailAttachment) {
    if (!ctx) return;
    setError(null);
    setNote(null);
    try {
      const bytes = await getGmailAttachment(ctx, attachment.messageId, attachment.attachmentId);
      let secretPassword = "";
      if (attachment.filename.endsWith(".pdf")) {
        const saved = await secretsService(ctx).listByKind("pdfStatement");
        for (const secret of saved) {
          const value = await secretsService(ctx).get(secret.id);
          if (value.ok) {
            secretPassword = value.value;
            break;
          }
        }
      }
      const extracted = await extractPdfWithOcr(bytes, secretPassword || undefined);
      const [accounts, transactions] = await Promise.all([
        accountsRepository(ctx).list(),
        transactionsRepository(ctx).list(),
      ]);
      const parsed = parseStatementText(extracted.text, transactions, accounts);
      const batchId = newId();
      const fingerprint = `gmail|${attachment.messageId}|${attachment.attachmentId}`;
      const alreadyProcessed = await runUnitOfWork(ctx, async (uow) => {
        const repo = importCandidatesRepository(uow.ctx);
        const prefix = `${fingerprint}|`;
        if (
          (await repo.list()).some(
            (candidate) =>
              candidate.fingerprint === fingerprint ||
              (candidate.fingerprint.startsWith(prefix) &&
                /^(0|[1-9]\d*)$/.test(candidate.fingerprint.slice(prefix.length))),
          )
        )
          return true;
        if (!parsed.lines.length) return false;
        await repo.createBatch({
          id: batchId,
          kind: mode === "demat" ? "demat" : "statement",
          status: "review",
          createdAt: uow.ctx.now(),
          sourceLabel: "gmail-readonly",
        });
        for (const [index, line] of parsed.lines.entries()) {
          await repo.createCandidate({
            batchId,
            kind: mode === "demat" ? "holding" : "transaction",
            status: "pending",
            fingerprint: `${fingerprint}|${index}`,
            payload: {
              rawText: line.description,
              confidenceNotes: [],
              amountMinor: line.amountMinor,
              type: line.isCredit ? "income" : "expense",
              localDate: line.localDate,
              merchantName: line.description,
              note: line.description,
            },
          });
        }
        return false;
      });
      setNote(
        alreadyProcessed
          ? "Attachment already processed. Review its existing entries."
          : `Attachment processed locally; ${parsed.lines.length} candidates; review entries before importing.`,
      );
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : "Attachment processing failed; no transaction created; no sensitive output.",
      );
    }
  }
  return (
    <section className="mb-6 space-y-3 text-sm">
      <PageHeader
        title={mode === "statement" ? "Statement import" : "Transaction import"}
        context="Integrations · Gmail"
      />
      <GoogleConnectionPanel scope={GOOGLE_GMAIL_SCOPE} />
      <details className="report-fold">
        <summary>Search Gmail</summary>
        <div className="mt-3 space-y-3">
          <p>Search by sender and age. Select an attachment to extract entries for local review.</p>
          <textarea
            className="w-full rounded border px-2 py-1"
            value={sender}
            onChange={(e) => setSender(e.target.value)}
            aria-label="Sender terms"
            placeholder="Sender addresses, one per line"
          />
          <div className="flex flex-wrap gap-2">
            <input
              className="rounded border px-2 py-1"
              aria-label="Message age (for example 30d or 6m)"
              value={newerThan}
              onChange={(e) => setNewerThan(e.target.value)}
            />
            <Button size="sm" disabled={!ctx} onClick={() => void fetch()}>
              Fetch read-only
            </Button>
          </div>
          <p>
            Status: {status} · {attachments.length} attachments. Last successful check:{" "}
            {last ? new Date(last).toLocaleString("en-IN") : "not recorded"}.
          </p>
          {error ? <p role="alert">{error}</p> : null}
          {note ? <p role="status">{note}</p> : null}
          <ul className="space-y-1">
            {attachments.map((a) => (
              <li key={`${a.messageId}-${a.attachmentId}`}>
                <button className="underline" onClick={() => void processAttachment(a)}>
                  {a.filename}
                </button>
              </li>
            ))}
          </ul>
          <p>
            <Link className="underline" href="#local-review">
              Review local entries
            </Link>
          </p>
        </div>
      </details>
    </section>
  );
}
