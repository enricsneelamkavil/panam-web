"use client";
import Link from "next/link";
import Image from "next/image";
import { useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { createWorker } from "tesseract.js";

import type {
  Account,
  Category,
  PaymentMethod,
  Transaction,
  TransactionType,
} from "@/domain/models/entities";
import type { ImportCandidate, ImportCandidateStatus } from "@/domain/models/supporting";
import { knownListFromNewlines } from "@/domain/services/master-data";
import {
  parseSmartTransaction,
  parseReceiptText,
  type SmartTransactionContext,
  type SmartTransactionSuggestion,
  parseSmartSuggestion,
} from "@/domain/import/transactionParser";
import {
  reconcileStatement,
  type ReconcileResult,
  type StatementLineItem,
} from "@/domain/import/statementReconciler";
import { parseRupees } from "@/domain/money";
import { accountsRepository } from "@/data/repositories/accounts";
import { categoriesRepository } from "@/data/repositories/categories";
import {
  approvedTransactionId,
  importCandidatesRepository,
} from "@/data/repositories/import-candidates";
import { runUnitOfWork } from "@/data/repositories/unit-of-work";
import { settingsRepository } from "@/data/repositories/settings";
import { isCloudDatabase } from "@/data/repositories/sync-outbox";
import { transactionsRepository } from "@/data/repositories/transactions";
import type { RepoContext } from "@/data/repositories/run";
import { newId } from "@/lib/ids";
import { useRepoContext } from "@/state/use-repo-context";
import { TransactionForm } from "./transaction-form";

const TYPES = new Set<TransactionType>([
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
const METHODS = new Set<PaymentMethod>(["cash", "upi", "card", "netBanking", "wallet", "other"]);

type SpeechRecognitionLike = {
  start(): void;
  stop(): void;
  abort(): void;
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult:
    | ((ev: {
        results: ArrayLike<
          ArrayLike<{ transcript: string; isFinal?: boolean }> & { isFinal?: boolean }
        >;
      }) => void)
    | null;
  onerror: ((ev: { error?: string }) => void) | null;
  onend: (() => void) | null;
};

export function TransactionNew() {
  const ctx = useRepoContext();
  const search = useSearchParams();
  const sp = useMemo(() => new URLSearchParams(search.toString()), [search]);
  const mode = sp.get("mode") ?? "";
  const [note, setNote] = useState(sp.get("note") ?? sp.get("text") ?? "");
  const [smart, setSmart] = useState<SmartTransactionSuggestion>({
    rawText: "",
    confidenceNotes: [],
  });
  const [smartVersion, setSmartVersion] = useState(0);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [knownUPIApps, setKnownUPIApps] = useState<string[]>([]);
  const [listening, setListening] = useState(false);
  const [voiceMessage, setVoiceMessage] = useState<string | null>(null);
  const [transcript, setTranscript] = useState("");
  const [voiceStatus, setVoiceStatus] = useState("idle");
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const [persistedKey, setPersistedKey] = useState(0);
  const [receiptFile, setReceiptFile] = useState<File | null>(null);
  const [receiptPreview, setReceiptPreview] = useState<string | null>(null);
  const [ocrText, setOcrText] = useState("");
  const [receiptMessage, setReceiptMessage] = useState<string | null>(null);
  const [ocrStatus, setOcrStatus] = useState<"idle" | "processing" | "ready" | "error">("idle");
  const [ocrProgress, setOcrProgress] = useState(0);
  const previewRef = useRef<string | null>(null);

  useEffect(() => {
    if (!ctx) return;
    let cancelled = false;
    async function load() {
      const [a, c, t, s] = await Promise.all([
        accountsRepository(ctx!).list(),
        categoriesRepository(ctx!).list(),
        transactionsRepository(ctx!).list(),
        settingsRepository(ctx!).get(),
      ]);
      if (cancelled) return;
      setAccounts(a);
      setCategories(c);
      setTransactions(t);
      setKnownUPIApps(knownListFromNewlines(s.knownUPIApps));
    }
    void load().catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [ctx]);
  useEffect(
    () => () => {
      recognitionRef.current?.abort();
      if (previewRef.current) URL.revokeObjectURL(previewRef.current);
    },
    [],
  );

  const context = useMemo<SmartTransactionContext>(
    () => ({ accounts, categories, transactions, knownUPIApps }),
    [accounts, categories, transactions, knownUPIApps],
  );
  const prefill = useMemo<Transaction>(() => {
    const typeParam = sp.get("type") ?? "";
    const type =
      smart.type ??
      (TYPES.has(typeParam as TransactionType) ? (typeParam as TransactionType) : "expense");
    const methodParam = sp.get("paymentMethod") ?? "";
    const paymentMethod =
      smart.paymentMethod ??
      (METHODS.has(methodParam as PaymentMethod) ? (methodParam as PaymentMethod) : undefined);
    const amountParam = sp.get("amount") ?? "";
    const parsed = parseRupees(amountParam === "" ? "0" : amountParam, { allowZero: true });
    const localDate = smart.localDate ?? sp.get("date") ?? sp.get("localDate") ?? "";
    const noteParam = smart.note ?? sp.get("note") ?? sp.get("text") ?? note;
    return {
      id: "prefill",
      createdAt: 0,
      updatedAt: 0,
      deviceId: "prefill",
      amountMinor: smart.amountMinor ?? (parsed.ok ? parsed.value : 0),
      occurredAt: 0,
      localDate,
      note: noteParam,
      type,
      ...(smart.merchantName
        ? { merchantName: smart.merchantName }
        : sp.get("merchantName")
          ? { merchantName: sp.get("merchantName")! }
          : {}),
      ...(smart.accountId
        ? { accountId: smart.accountId }
        : sp.get("accountId")
          ? { accountId: sp.get("accountId")! }
          : {}),
      ...(sp.get("toAccountId") ? { toAccountId: sp.get("toAccountId")! } : {}),
      ...(smart.categoryId
        ? { categoryId: smart.categoryId }
        : sp.get("categoryId")
          ? { categoryId: sp.get("categoryId")! }
          : {}),
      ...(paymentMethod ? { paymentMethod } : {}),
      ...(smart.upiApp
        ? { upiApp: smart.upiApp }
        : sp.get("upiApp")
          ? { upiApp: sp.get("upiApp")! }
          : {}),
      ...(sp.get("paidByPersonId") ? { paidByPersonId: sp.get("paidByPersonId")! } : {}),
      ...(smart.refundedTransactionId
        ? { refundedTransactionId: smart.refundedTransactionId }
        : sp.get("refundedTransactionId")
          ? { refundedTransactionId: sp.get("refundedTransactionId")! }
          : {}),
      isSplit: false,
      isLendingRepayment: false,
      isCardPaymentSettlement: false,
    };
  }, [sp, smart, note]);

  function applySuggestion(suggestion: SmartTransactionSuggestion) {
    setSmart(suggestion);
    setSmartVersion((v) => v + 1);
  }
  function applySmartText(text: string, source: "voice" | "receipt" | "text") {
    const suggestion =
      source === "receipt"
        ? parseReceiptText(text, context)
        : parseSmartTransaction(text, context, source === "voice" ? "voice" : "text");
    applySuggestion(suggestion);
    return suggestion;
  }

  async function startVoice() {
    const w = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionLike;
      webkitSpeechRecognition?: new () => SpeechRecognitionLike;
    };
    const Ctor = w.SpeechRecognition ?? w.webkitSpeechRecognition;
    if (!Ctor) {
      setVoiceStatus("unsupported");
      setVoiceMessage(
        "Speech recognition unsupported; type transcript manually. No cloud transcription.",
      );
      return;
    }
    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error("microphone unavailable");
      }
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach((t) => t.stop());
    } catch {
      setVoiceStatus("permission-denied");
      setVoiceMessage(
        "Microphone permission denied/unavailable; type transcript manually. No transaction saved.",
      );
      return;
    }
    try {
      const recognition = new Ctor();
      recognitionRef.current = recognition;
      recognition.lang = "en-IN";
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.onresult = (ev) => {
        const parts: string[] = [];
        for (let i = 0; i < ev.results.length; i += 1) {
          parts.push(ev.results[i]?.[0]?.transcript ?? "");
        }
        const text = parts.join(" ").trim();
        setTranscript(text);
        setNote(text);
      };
      recognition.onerror = (ev) => {
        setVoiceStatus(`error:${ev.error ?? "recognition"}`);
        setVoiceMessage(
          "Recognition error; type transcript manually or retry. No transaction saved.",
        );
        setListening(false);
      };
      recognition.onend = () => setListening(false);
      recognition.start();
      setListening(true);
      setVoiceStatus("listening");
      setVoiceMessage(null);
    } catch {
      setVoiceStatus("error");
      setVoiceMessage("Recognition start failed; type transcript manually.");
      setListening(false);
    }
  }
  function stopVoice() {
    recognitionRef.current?.stop();
    setListening(false);
    setVoiceStatus("stopped");
  }

  async function saveCandidate() {
    if (!ctx) return;
    const raw = transcript || ocrText || note;
    const suggestion = applySmartText(
      raw,
      mode === "receipt" ? "receipt" : mode === "voice" ? "voice" : "text",
    );
    const now = ctx.now();
    const batchId = newId();
    await runUnitOfWork(ctx, (uow) => {
      const repo = importCandidatesRepository(uow.ctx);
      return (async () => {
        await repo.createBatch({
          kind: "email",
          status: "review",
          createdAt: now,
          sourceLabel: mode === "receipt" ? "receipt OCR" : "voice/manual",
          id: batchId,
        });
        await repo.createCandidate({
          batchId,
          kind: "transaction",
          status: "pending",
          fingerprint: `${raw}|${JSON.stringify(suggestion)}`,
          payload: suggestion,
        });
      })();
    });
    setPersistedKey((k) => k + 1);
  }

  async function processReceipt(file: File | null) {
    if (!file) return;
    setReceiptFile(file);
    setOcrStatus("processing");
    setOcrProgress(0);
    setReceiptMessage(null);
    setOcrText("");
    if (previewRef.current) URL.revokeObjectURL(previewRef.current);
    const url = URL.createObjectURL(file);
    previewRef.current = url;
    setReceiptPreview(url);
    let worker: Awaited<ReturnType<typeof createWorker>> | null = null;
    try {
      worker = await createWorker("eng", 1, {
        workerPath: "/ocr/worker.min.js",
        corePath: "/ocr",
        logger: (m) => {
          if (m.status === "recognizing text" && typeof m.progress === "number")
            setOcrProgress(m.progress);
        },
      });
      const result = await worker.recognize(file);
      const text = result.data.text ?? "";
      setOcrText(text);
      setOcrStatus("ready");
      setReceiptMessage(
        text.trim()
          ? "OCR complete; review/edit extracted text + fields; no automatic save. Failed/empty extraction creates no transaction."
          : "OCR empty; retry or type manually. No transaction saved.",
      );
    } catch {
      setOcrStatus("error");
      setReceiptMessage(
        "OCR failed; retry, choose another image, or type manually. No transaction saved; no upload.",
      );
    } finally {
      await worker?.terminate();
    }
  }

  return (
    <section className="space-y-4">
      <TransactionForm key={`${smartVersion}`} mode="create" transaction={prefill} />
      <details open={Boolean(mode) || undefined} className="space-y-3 border-t py-4">
        <summary className="cursor-pointer text-sm font-medium">
          Import tools and saved drafts
        </summary>
        <nav
          aria-label="Entry methods"
          className="flex flex-wrap gap-4 text-sm text-primary underline"
        >
          <Link href="/flow/new/?mode=voice">Voice entry</Link>
          <Link href="/flow/new/?mode=receipt">Scan receipt</Link>
          <Link href="/flow/new/?mode=statement">Match statement line</Link>
        </nav>
        <div className="rounded border p-3 text-sm">
          <p className="font-medium">Draft from text</p>
          <p className="text-muted-foreground">
            Describe a payment, then review the suggested fields before saving.
          </p>
          <label className="mt-2 block">
            Smart text (voice/receipt/manual; review before save)
            <textarea
              className="mt-1 w-full rounded border bg-background px-2 py-1"
              value={transcript}
              onChange={(e) => setTranscript(e.target.value)}
              placeholder="e.g. spent ₹50 at Cafe on 2026-01-15 via UPI"
            />
          </label>
          <button
            type="button"
            className="mt-2 rounded border px-3 py-1"
            onClick={() => applySmartText(transcript || note, "text")}
          >
            Apply smart suggestions
          </button>
        </div>
        {mode === "voice" ? (
          <div className="rounded border p-3 text-sm">
            <p className="font-medium">Voice entry</p>
            <p className="text-muted-foreground">
              Allow microphone access to dictate an entry. Review or edit the transcript before
              saving. Availability depends on your browser.
            </p>
            <div className="mt-2 flex gap-2">
              <button
                type="button"
                className="rounded border px-3 py-1"
                onClick={() => void startVoice()}
                disabled={listening}
              >
                Start recording
              </button>
              <button
                type="button"
                className="rounded border px-3 py-1"
                onClick={stopVoice}
                disabled={!listening}
              >
                Stop recording
              </button>
              <button
                type="button"
                className="rounded border px-3 py-1"
                onClick={() => applySmartText(transcript, "voice")}
                disabled={!transcript.trim()}
              >
                Apply voice suggestions
              </button>
            </div>
            <p className="mt-1 text-xs">Status {voiceStatus}</p>
            {voiceMessage ? (
              <p role="alert" className="mt-1">
                {voiceMessage}
              </p>
            ) : null}
            <label className="mt-2 block">
              Editable transcript / manual text
              <textarea
                className="mt-1 w-full rounded border bg-background px-2 py-1"
                value={transcript}
                onChange={(e) => {
                  setTranscript(e.target.value);
                  setNote(e.target.value);
                }}
              />
            </label>
          </div>
        ) : null}
        {mode === "receipt" ? (
          <div className="rounded border p-3 text-sm">
            <p className="font-medium">Receipt scan</p>
            <p className="text-muted-foreground">
              Choose a receipt image to read its text locally, then check the suggested total. The
              first scan may download language files.
            </p>
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              <label>
                Camera
                <input
                  type="file"
                  accept="image/*"
                  capture="environment"
                  onChange={(e) => void processReceipt(e.target.files?.[0] ?? null)}
                />
              </label>
              <label>
                Image file
                <input
                  type="file"
                  accept="image/*"
                  onChange={(e) => void processReceipt(e.target.files?.[0] ?? null)}
                />
              </label>
            </div>
            {receiptFile ? <p className="mt-1">Selected {receiptFile.name}</p> : null}
            {receiptPreview ? (
              <Image
                className="mt-2 max-h-48 w-auto rounded border"
                src={receiptPreview}
                width={320}
                height={192}
                unoptimized
                alt="Receipt preview"
              />
            ) : null}
            <p className="mt-1 text-xs">
              OCR {ocrStatus}
              {ocrStatus === "processing" ? ` ${Math.round(ocrProgress * 100)}%` : ""}
            </p>
            {receiptMessage ? (
              <p role="status" className="mt-1">
                {receiptMessage}
              </p>
            ) : null}
            <label className="mt-2 block">
              Extracted text review / manual correction
              <textarea
                className="mt-1 min-h-24 w-full rounded border bg-background px-2 py-1"
                value={ocrText}
                onChange={(e) => setOcrText(e.target.value)}
              />
            </label>
            <div className="mt-2 flex gap-2">
              <button
                type="button"
                className="rounded border px-3 py-1"
                onClick={() => applySmartText(ocrText, "receipt")}
                disabled={!ocrText.trim()}
              >
                Apply OCR suggestions
              </button>
              <button
                type="button"
                className="rounded border px-3 py-1"
                onClick={() => void processReceipt(receiptFile)}
                disabled={!receiptFile || ocrStatus === "processing"}
              >
                Retry OCR
              </button>
            </div>
          </div>
        ) : null}
        {mode === "statement" ? (
          <StatementReconciliation
            transactions={transactions}
            accounts={accounts}
            applySuggestion={ctx && !isCloudDatabase(ctx.db) ? applySuggestion : undefined}
          />
        ) : null}
        <PersistedCandidateReview key={persistedKey} ctx={ctx} applySuggestion={applySuggestion} />
        <button
          type="button"
          className="rounded border px-3 py-1 text-sm"
          onClick={() => void saveCandidate()}
          disabled={!ctx}
        >
          Save review candidate (no financial write)
        </button>
      </details>
    </section>
  );
}

function PersistedCandidateReview({
  ctx,
  applySuggestion,
}: {
  ctx: RepoContext | null;
  applySuggestion: (suggestion: SmartTransactionSuggestion) => void;
}) {
  const [items, setItems] = useState<ImportCandidate[]>([]);
  useEffect(() => {
    let cancelled = false;
    async function load() {
      if (!ctx) return;
      try {
        const repository = importCandidatesRepository(ctx);
        const rows = await repository.list();
        const statementIds = new Set(
          isCloudDatabase(ctx.db) ? (await repository.listStatementCandidates()).map(({ id }) => id) : [],
        );
        if (!cancelled) setItems(rows.filter(({ id }) => !statementIds.has(id)));
      } catch {}
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [ctx]);
  async function status(id: string, value: ImportCandidateStatus) {
    if (!ctx) return;
    const updated = await runUnitOfWork(ctx, (uow) =>
      importCandidatesRepository(uow.ctx).setStatus(id, value),
    );
    setItems((old) => old.flatMap((x) => (x.id === id ? (updated ? [updated] : []) : [x])));
  }
  return (
    <section className="rounded border p-3 text-sm">
      <h2 className="font-semibold">Saved drafts</h2>
      <p className="text-xs text-muted-foreground">
        Review a saved draft to fill in the transaction form.
      </p>
      {items.length === 0 ? (
        <p>No saved drafts.</p>
      ) : (
        <ul className="space-y-1">
          {items.map((c) => (
            <li key={c.id} className="flex flex-wrap justify-between gap-2">
              <span>
                {c.kind} {c.status}
              </span>
              <span>
                <button
                  type="button"
                  className="underline"
                  disabled={!!approvedTransactionId(c)}
                  onClick={() =>
                    (() => {
                      const valid = parseSmartSuggestion(c.payload);
                      if (valid) applySuggestion(valid);
                    })()
                  }
                >
                  Review draft
                </button>{" "}
                <button
                  type="button"
                  className="underline"
                  disabled={!!approvedTransactionId(c)}
                  onClick={() => void status(c.id, "accepted")}
                >
                  Mark accepted
                </button>{" "}
                <button
                  type="button"
                  className="underline"
                  disabled={!!approvedTransactionId(c)}
                  onClick={() => void status(c.id, "rejected")}
                >
                  Reject
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function StatementReconciliation({
  transactions,
  accounts,
  applySuggestion,
}: {
  transactions: readonly Transaction[];
  accounts: readonly Account[];
  applySuggestion: ((suggestion: SmartTransactionSuggestion) => void) | undefined;
}) {
  const [amount, setAmount] = useState("");
  const [localDate, setLocalDate] = useState("");
  const [description, setDescription] = useState("");
  const [lastFourDigits, setLastFourDigits] = useState("");
  const [isCredit, setIsCredit] = useState(false);
  const [result, setResult] = useState<ReconcileResult | null>(null);
  function reconcile() {
    const parsed = parseRupees(amount, { allowZero: true });
    if (!parsed.ok || !localDate) return;
    const entry: StatementLineItem = {
      amountMinor: parsed.value,
      isCredit,
      localDate,
      description,
      ...(lastFourDigits.trim() ? { lastFourDigits: lastFourDigits.trim() } : {}),
    };
    setResult(reconcileStatement([entry], transactions, accounts));
  }
  return (
    <section className="rounded border p-3 text-sm">
      <h2 className="font-semibold">Match a statement line</h2>
      <p className="text-xs">
        Check an entry against existing transactions by amount, date and account. {applySuggestion
          ? "Review unmatched entries before saving."
          : "Use Financial Imports to review unmatched statement entries."}
      </p>
      <div className="grid gap-2 sm:grid-cols-2">
        <input
          className="rounded border px-2 py-1"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          placeholder="Amount"
        />
        <input
          className="rounded border px-2 py-1"
          type="date"
          value={localDate}
          onChange={(e) => setLocalDate(e.target.value)}
        />
        <input
          className="rounded border px-2 py-1"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="Description"
        />
        <input
          className="rounded border px-2 py-1"
          value={lastFourDigits}
          onChange={(e) => setLastFourDigits(e.target.value)}
          placeholder="Last four"
        />
      </div>
      <label className="mt-2 flex gap-2">
        <input type="checkbox" checked={isCredit} onChange={(e) => setIsCredit(e.target.checked)} />
        Credit
      </label>
      <button type="button" className="mt-2 rounded border px-3 py-1" onClick={reconcile}>
        Reconcile
      </button>
      {result ? (
        <div className="mt-2 text-xs">
          Matched {result.matchedCount}; unmatched {result.unmatched.length}.
          {result.unmatched.map((u, i) => (
            <div key={i} className="mt-1 flex justify-between gap-2">
              <span>
                {u.rawDescription} {u.parsed.type} {u.parsed.amountMinor}
              </span>
              {applySuggestion && <button
                type="button"
                className="underline"
                onClick={() =>
                  applySuggestion({
                    rawText: u.rawDescription,
                    confidenceNotes: [],
                    amountMinor: u.parsed.amountMinor,
                    type: u.parsed.type,
                    localDate: u.parsed.localDate,
                    ...(u.parsed.merchantName ? { merchantName: u.parsed.merchantName } : {}),
                    ...(u.parsed.note ? { note: u.parsed.note } : {}),
                    ...(u.parsed.categoryId ? { categoryId: u.parsed.categoryId } : {}),
                    ...(u.matchedRefundTransactionId
                      ? { refundedTransactionId: u.matchedRefundTransactionId }
                      : {}),
                  })
                }
              >
                Review unmatched
              </button>}
            </div>
          ))}
        </div>
      ) : null}
    </section>
  );
}
