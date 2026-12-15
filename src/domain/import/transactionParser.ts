/** Deterministic-first smart transaction drafting; no AI, no writes. */
import { z } from "zod";
import { isLocalDate, type LocalDate } from "../dates";
import type {
  Account,
  Category,
  PaymentMethod,
  Transaction,
  TransactionType,
} from "../models/entities";
import { parseRupees } from "../money";
import { compatibleAccounts } from "../services/payment-method";
import { matchRefund } from "./refundMatcher";

export type SmartTransactionContext = {
  readonly accounts: readonly Account[];
  readonly categories: readonly Category[];
  readonly transactions: readonly Transaction[];
  readonly knownUPIApps?: readonly string[];
};

export type SmartTransactionSuggestion = {
  readonly amountMinor?: number | undefined;
  readonly type?: TransactionType;
  readonly localDate?: LocalDate | undefined;
  readonly merchantName?: string | undefined;
  readonly note?: string | undefined;
  readonly categoryId?: string | undefined;
  readonly accountId?: string | undefined;
  readonly paymentMethod?: PaymentMethod | undefined;
  readonly upiApp?: string | undefined;
  readonly refundedTransactionId?: string | undefined;
  readonly rawText: string;
  readonly confidenceNotes: readonly string[];
  sectionId?: string | undefined;
  sectionTargetAccountId?: string | undefined;
  legacyStatementFingerprint?: string | undefined;
  sectionInstrument?: "bank" | "creditCard" | undefined;
};

const MONTHS: Readonly<Record<string, number>> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};
const AMOUNT_RE = /(?:₹|rs\.?|inr)?\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i;
const TOTAL_LINE_RE =
  /(grand\s+total|total\s+amount|amount\s+due|amount\s+payable|balance\s+due|net\s+total|net\s+amount|total)\s*[:\-]?\s*(?:₹|rs\.?|inr)?\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i;

export function parseSmartTransaction(
  rawText: string,
  context: SmartTransactionContext,
  source: "voice" | "text" = "text",
): SmartTransactionSuggestion {
  return draftFromText(rawText, context, source === "voice" ? "voice" : "text", false);
}

export function parseReceiptText(
  rawText: string,
  context: SmartTransactionContext,
): SmartTransactionSuggestion {
  return draftFromText(rawText, context, "receipt", true);
}

function draftFromText(
  rawText: string,
  context: SmartTransactionContext,
  _source: string,
  receipt: boolean,
): SmartTransactionSuggestion {
  const text = rawText.trim();
  const confidenceNotes: string[] = [];
  const lower = text.toLowerCase();
  const amountMinor = receipt ? extractReceiptTotal(text) : extractAmount(text);
  if (amountMinor === undefined) confidenceNotes.push("Amount not extracted; enter manually.");
  const suggestedType = suggestType(lower);
  const type = receipt && suggestedType !== "refund" ? "expense" : suggestedType;
  const localDate = extractSmartLocalDate(text);
  if (!localDate) confidenceNotes.push("Date not extracted; choose date.");
  const merchantName = extractMerchant(text, receipt);
  const paymentMethod = suggestPaymentMethod(lower);
  const upiApp = suggestUpiApp(text, context.knownUPIApps ?? []);
  const accountId = suggestAccount(
    text,
    context.accounts,
    paymentMethod,
    merchantName,
    context.transactions,
  );
  const categoryId = suggestCategory(text, merchantName, context, localDate, amountMinor, type);
  if (!merchantName) confidenceNotes.push("Merchant/description not extracted.");
  const base = {
    rawText: text,
    confidenceNotes,
    ...(amountMinor !== undefined ? { amountMinor } : {}),
    type,
    ...(localDate ? { localDate } : {}),
    ...(merchantName ? { merchantName } : {}),
    ...(paymentMethod ? { paymentMethod } : {}),
    ...(upiApp ? { upiApp } : {}),
    ...(accountId ? { accountId } : {}),
    ...(categoryId ? { categoryId } : {}),
  };
  if (type !== "refund" || !amountMinor || !localDate) return base;
  const matched = matchRefund(
    {
      amountMinor,
      type: "income",
      localDate,
      ...(merchantName ? { merchantName } : {}),
      note: text,
    },
    context.transactions,
  ).matched;
  return matched
    ? {
        ...base,
        refundedTransactionId: matched.id,
        ...(!categoryId && matched.categoryId ? { categoryId: matched.categoryId } : {}),
      }
    : base;
}

function extractAmount(text: string): number | undefined {
  const withoutDates = text
    .replace(/\b\d{4}-\d{1,2}-\d{1,2}\b/g, " ")
    .replace(/\b\d{1,2}[\/-]\d{1,2}[\/-]\d{4}\b/g, " ")
    .replace(
      /\b\d{1,2}\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+\d{4}\b/gi,
      " ",
    );
  const match = withoutDates.match(AMOUNT_RE);
  return parseAmount(match?.[1]);
}
function extractReceiptTotal(text: string): number | undefined {
  const lines = text.split(/\r?\n/);
  const priorities = [
    /grand\s+total/i,
    /amount\s+(?:due|payable)/i,
    /balance\s+due/i,
    /total\s+amount/i,
    /net\s+total/i,
    /\btotal\b/i,
  ];
  for (const priority of priorities) {
    for (const line of lines) {
      if (/subtotal/i.test(line) || !priority.test(line)) continue;
      const match = line.match(TOTAL_LINE_RE);
      const amount = parseAmount(match?.[2]);
      if (amount !== undefined) return amount;
    }
  }
  const match = text.match(TOTAL_LINE_RE);
  const amount = parseAmount(match?.[2]);
  return amount;
}
function parseAmount(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const parsed = parseRupees(raw);
  return parsed.ok && parsed.value > 0 ? parsed.value : undefined;
}
function suggestType(lower: string): TransactionType {
  if (/\b(refund|reversal|chargeback|charge back)\b/.test(lower)) return "refund";
  if (/\b(salary|income|payment received|credited)\b/.test(lower)) return "income";
  if (/\b(interest)\b/.test(lower)) return "interest";
  if (/\b(dividend)\b/.test(lower)) return "dividend";
  if (/\b(cash withdrawal|atm withdrawal|withdrew)\b/.test(lower)) return "cashWithdrawal";
  if (/\b(tax|fee|charges)\b/.test(lower)) return "taxAndFee";
  if (/\b(self transfer|own transfer|transfer to self)\b/.test(lower)) return "selfTransfer";
  return "expense";
}
export function extractSmartLocalDate(text: string): LocalDate | undefined {
  let match = text.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  const year = match?.[1];
  const month = match?.[2];
  const day = match?.[3];
  if (year && month && day && valid(year, month, day)) return `${year}-${month}-${day}`;
  match = text.match(/\b(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})\b/);
  const d = match?.[1];
  const m = match?.[2];
  const y = match?.[3];
  if (d && m && y && valid(y, m, d)) return `${y}-${pad(m)}-${pad(d)}`;
  match = text.match(
    /\b(\d{1,2})\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+(\d{4})\b/i,
  );
  const day2 = match?.[1];
  const monthName = match?.[2];
  const year2 = match?.[3];
  const monthNumber = monthName ? MONTHS[monthName.toLowerCase()] : undefined;
  if (day2 && monthNumber && year2 && valid(year2, String(monthNumber), day2))
    return `${year2}-${pad(String(monthNumber))}-${pad(day2)}`;
  return undefined;
}
function valid(year: string, month: string, day: string): boolean {
  const m = Number(month),
    d = Number(day);
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const probe = `${year}-${pad(month)}-${pad(day)}`;
  return isLocalDate(probe);
}
function pad(value: string): string {
  return value.padStart(2, "0");
}
function extractMerchant(text: string, receipt: boolean): string | undefined {
  const named = text.match(
    /(?:merchant|payee|vendor|paid\s+to|payment\s+to)\s*[:\-]?\s*([^\n,]+)/i,
  );
  if (named?.[1]) return cleanName(named[1]);
  const at = text.match(/\bat\s+([A-Za-z][A-Za-z0-9 &.'-]*?)(?=\s+(?:on|via|using|with|for)\b|$)/i);
  if (at?.[1]) return cleanName(at[1]);
  if (receipt) {
    for (const line of text.split(/\r?\n/)) {
      const value = line.trim();
      if (
        !value ||
        TOTAL_LINE_RE.test(value) ||
        AMOUNT_RE.test(value) ||
        extractSmartLocalDate(value) ||
        /^(receipt|invoice|tax|gst|total|subtotal|thank)/i.test(value)
      )
        continue;
      return cleanName(value);
    }
  }
  return undefined;
}
function cleanName(value: string): string | undefined {
  const name = value.trim().replace(/\s+/g, " ");
  return name.length > 0 ? name.slice(0, 100) : undefined;
}
export function suggestPaymentMethod(lower: string): PaymentMethod | undefined {
  if (/\b(upi|@[a-z]|gpay|google pay|phonepe|paytm|bhim)\b/.test(lower)) return "upi";
  if (/\bcash\b/.test(lower)) return "cash";
  if (/\b(card|credit card|debit card|visa|mastercard|rupay|amex)\b/.test(lower)) return "card";
  if (/\b(net banking|netbanking|neft|imps|rtgs)\b/.test(lower)) return "netBanking";
  if (/\bwallet\b/.test(lower)) return "wallet";
  return undefined;
}
function suggestUpiApp(text: string, known: readonly string[]): string | undefined {
  const lower = text.toLowerCase();
  return known.find((name) => name.trim() && lower.includes(name.toLowerCase()));
}
function suggestAccount(
  text: string,
  accounts: readonly Account[],
  paymentMethod: PaymentMethod | undefined,
  merchantName: string | undefined,
  transactions: readonly Transaction[],
): string | undefined {
  const lower = text.toLowerCase();
  const last4 = text.match(/\b\d{4}\b/)?.[0];
  if (last4) {
    const found = accounts.find((a) => a.lastFourDigits === last4);
    if (found) return found.id;
  }
  const named = accounts.find(
    (a) => a.name.trim().length > 1 && lower.includes(a.name.toLowerCase()),
  );
  if (named) return named.id;
  if (merchantName) {
    const history = transactions.find(
      (t) => t.merchantName?.toLowerCase() === merchantName.toLowerCase() && t.accountId,
    );
    if (history?.accountId) return history.accountId;
  }
  const candidates = paymentMethod
    ? compatibleAccounts(paymentMethod, [...accounts])
    : [...accounts];
  return candidates.length === 1 ? candidates[0]?.id : undefined;
}
function suggestCategory(
  text: string,
  merchantName: string | undefined,
  context: SmartTransactionContext,
  localDate: LocalDate | undefined,
  amountMinor: number | undefined,
  type: TransactionType,
): string | undefined {
  const lower = text.toLowerCase();
  if (merchantName) {
    const merchant = merchantName.toLowerCase();
    const history = context.transactions.find(
      (t) => t.categoryId && t.merchantName?.toLowerCase() === merchant,
    );
    if (history?.categoryId) return history.categoryId;
  }
  const named = context.categories.find(
    (c) => c.name.trim().length > 1 && lower.includes(c.name.toLowerCase()),
  );
  if (named) return named.id;
  if (type === "refund" && amountMinor && localDate) {
    const matched = matchRefund(
      {
        amountMinor,
        type: "income",
        localDate,
        ...(merchantName ? { merchantName } : {}),
        note: text,
      },
      context.transactions,
    ).matched;
    if (matched?.categoryId) return matched.categoryId;
  }
  return undefined;
}

const suggestionSchema = z.strictObject({
  amountMinor: z.number().int().positive().optional(),
  type: z.enum([
    "income",
    "expense",
    "selfTransfer",
    "refund",
    "cashWithdrawal",
    "interest",
    "dividend",
    "taxAndFee",
    "adjustment",
  ]),
  localDate: z.string().refine(isLocalDate).optional(),
  merchantName: z.string().optional(),
  note: z.string().optional(),
  categoryId: z.string().optional(),
  accountId: z.string().optional(),
  paymentMethod: z.enum(["cash", "upi", "card", "netBanking", "wallet", "other"]).optional(),
  upiApp: z.string().optional(),
  refundedTransactionId: z.string().optional(),
  rawText: z.string(),
  confidenceNotes: z.array(z.string()),
  /** Section membership for multi-account statements; not used to build the transaction. */
  sectionId: z.string().optional(),
  sectionTargetAccountId: z.string().optional(),
  legacyStatementFingerprint: z.string().optional(),
  sectionInstrument: z.enum(["bank", "creditCard"]).optional(),
});
/** Validate persisted/AI-shaped unknown output before prefill; never writes. */
export function parseSmartSuggestion(payload: unknown): SmartTransactionSuggestion | null {
  const parsed = suggestionSchema.safeParse(payload);
  return parsed.success ? parsed.data : null;
}
