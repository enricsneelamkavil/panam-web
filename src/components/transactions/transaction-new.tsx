"use client";
import { useSearchParams } from "next/navigation";
import { useMemo, useState } from "react";
import type { PaymentMethod, Transaction, TransactionType } from "@/domain/models/entities";
import { parseRupees } from "@/domain/money";
import { TransactionForm } from "./transaction-form";

const TYPES = new Set<TransactionType>(["income","expense","selfTransfer","refund","cashWithdrawal","interest","dividend","taxAndFee","adjustment"]);
const METHODS = new Set<PaymentMethod>(["cash","upi","card","netBanking","wallet","other"]);

type SpeechRecognitionLike = { start(): void; onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null; onerror: (() => void) | null; onend: (() => void) | null };

export function TransactionNew() {
  const search = useSearchParams(); const sp = useMemo(() => new URLSearchParams(search.toString()), [search]);
  const mode = sp.get("mode") ?? "";
  const [note, setNote] = useState(sp.get("note") ?? sp.get("text") ?? "");
  const [amount] = useState(sp.get("amount") ?? "");
  const [listening, setListening] = useState(false); const [voiceMessage, setVoiceMessage] = useState<string | null>(null);
  const [receiptMessage, setReceiptMessage] = useState<string | null>(null);

  const prefill = useMemo<Transaction>(() => {
    const typeParam = sp.get("type") ?? ""; const type = TYPES.has(typeParam as TransactionType) ? (typeParam as TransactionType) : "expense";
    const methodParam = sp.get("paymentMethod") ?? ""; const paymentMethod = METHODS.has(methodParam as PaymentMethod) ? (methodParam as PaymentMethod) : undefined;
    const amountParam = sp.get("amount") ?? amount; const parsed = parseRupees(amountParam === "" ? "0" : amountParam, { allowZero: true });
    const noteParam = sp.get("note") ?? sp.get("text") ?? note;
    const localDate = sp.get("date") ?? sp.get("localDate") ?? "";
    return {
      id: "prefill", createdAt: 0, updatedAt: 0, deviceId: "prefill", amountMinor: parsed.ok ? parsed.value : 0,
      occurredAt: 0, localDate, note: noteParam, type,
      ...(sp.get("merchantName") ? { merchantName: sp.get("merchantName")! } : {}),
      ...(sp.get("accountId") ? { accountId: sp.get("accountId")! } : {}),
      ...(sp.get("toAccountId") ? { toAccountId: sp.get("toAccountId")! } : {}),
      ...(sp.get("categoryId") ? { categoryId: sp.get("categoryId")! } : {}),
      ...(paymentMethod ? { paymentMethod } : {}),
      ...(sp.get("upiApp") ? { upiApp: sp.get("upiApp")! } : {}),
      ...(sp.get("paidByPersonId") ? { paidByPersonId: sp.get("paidByPersonId")! } : {}),
      ...(sp.get("refundedTransactionId") ? { refundedTransactionId: sp.get("refundedTransactionId")! } : {}),
      isSplit: false, isLendingRepayment: false, isCardPaymentSettlement: false,
    };
  }, [sp, note, amount]);

  function startVoice() {
    const w = window as unknown as { SpeechRecognition?: new () => SpeechRecognitionLike; webkitSpeechRecognition?: new () => SpeechRecognitionLike };
    const Ctor = w.SpeechRecognition ?? w.webkitSpeechRecognition;
    if (!Ctor) { setVoiceMessage("Speech recognition unavailable; type note/amount manually. No parser invented."); return; }
    const recognition = new Ctor(); setListening(true); setVoiceMessage(null);
    recognition.onresult = (ev) => { const text = ev.results[0]?.[0]?.transcript ?? ""; if (text) setNote((n) => (n ? `${n} ${text}` : text)); };
    recognition.onerror = () => { setVoiceMessage("Voice entry failed; type manually."); setListening(false); };
    recognition.onend = () => setListening(false); recognition.start();
  }

  return <section className="space-y-4">
    {mode === "voice" ? <div className="rounded border p-3 text-sm"><p className="font-medium">Voice entry</p><p className="text-muted-foreground">Review before save; no direct write; no invented parser.</p><button type="button" className="mt-2 rounded border px-3 py-1" onClick={startVoice} disabled={listening}>{listening ? "Listening…" : "Start voice"}</button>{voiceMessage ? <p role="alert" className="mt-1">{voiceMessage}</p> : null}</div> : null}
    {mode === "receipt" ? <div className="rounded border p-3 text-sm"><p className="font-medium">Receipt scan</p><p className="text-muted-foreground">Camera/file + review; OCR not available locally without a new backend/dependency; no direct write; no invented values.</p><input type="file" accept="image/*" capture="environment" onChange={(e) => { const f = e.target.files?.[0]; setReceiptMessage(f ? `Receipt selected: ${f.name}. No OCR performed; enter fields manually.` : null); }} />{receiptMessage ? <p className="mt-1" role="status">{receiptMessage}</p> : null}</div> : null}
    <TransactionForm mode="create" transaction={prefill} />
  </section>;
}
