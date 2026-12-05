import { startOfLocalDayInstant, toLocalDate } from "../dates";
import type { TransactionType } from "../models/entities";
import { parseRupees } from "../money";
import { extractSmartLocalDate, suggestPaymentMethod } from "./transactionParser";

export const emailTransactionTypes = [
  "expense",
  "income",
  "refund",
  "interest",
  "dividend",
  "taxAndFee",
] as const satisfies readonly TransactionType[];
export type EmailTransactionType = (typeof emailTransactionTypes)[number];

const datePattern = String.raw`\b(?:\d{4}-\d{2}-\d{2}|\d{1,2}[-/]\d{1,2}[-/]\d{2,4}|\d{1,2}[ /-](?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*[ /-]\d{2,4})\b`;
const timePattern = String.raw`\d{1,2}:\d{2}(?::\d{2})?(?:\s*(?:AM|PM))?`;
const currencyPattern = String.raw`(?:₹|\bRs\.?|\b(?:INR|USD|EUR|GBP|AED|AUD|CAD|CHF|HKD|JPY|KWD|NPR|OMR|QAR|SAR|SGD|THB|NZD|CNY|ZAR)\b|€|£)`;
const numberPattern = String.raw`(?<![\d.,])[+−-]?\d[\d,]{0,39}(?:\.\d{1,20})?(?![\d,]|\.\d)`;
const moneyPattern = `(${currencyPattern})[ \\t]*(${numberPattern})|(${numberPattern})[ \\t]*(${currencyPattern})`;
const transactionVerb =
  /\b(?:debited|credited|spent|charged|refund(?:ed)?|purchased|withdrawn|sent|received|paid|reversed|card.{0,35}used for)\b/i;
const detailLabels =
  /\b(?:available(?:\s+credit)?\s+(?:balance|limit)|avl\.?\s*(?:bal(?:ance)?|lmt)|balance\s+available|credit\s+limit|(?:total\s+)?(?:amount\s+)?due|outstanding|(?:INR|billed|billing|settled|posted)\s+amount|INR\s+equivalent)\b/i;
const settlements =
  /\b(?:card\s+(?:bill\s+)?payment|payment\s+(?:received\s+)?(?:towards|for|on|to)\s+(?:your\s+|the\s+)?(?:credit\s+)?card|(?:loan|emi|lending)\s+repayment|(?:loan|emi)\s+(?:payment|instal+l?ment)|repayment\s+(?:received|made)|own\s+account|self[- ]transfer|(?:cash|atm)\s+withdrawal|withdrawn\s+(?:at|from)\s+(?:an?\s+)?ATM)\b/i;

const institutionParsers = [
  {
    institution: "hdfc",
    sender: /(?:^|[@.])hdfcbank\.com$/i,
    merchant: /\bVPA\s+([^\n,;]+?)(?=\s+on\b|[\n,;]|$)/i,
  },
  {
    institution: "icici",
    sender: /(?:^|[@.])icicibank\.com$/i,
    merchant: /\bInfo\s*[:=-]\s*([^\n;]+)/i,
  },
  {
    institution: "sbi",
    sender: /(?:^|[@.])(?:sbi\.co\.in|sbicard\.com)$/i,
    merchant: /\b(?:at|towards)\s+([A-Za-z][^\n,;]*?)(?=\s+on\b|[\n,;]|$)/i,
  },
] as const;

export function transactionEmailText(body: string, format: string | null): string {
  if (format !== "html") return body;
  const entities: Record<string, string> = {
    nbsp: " ",
    ensp: " ",
    emsp: " ",
    rsquo: "’",
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
    rupee: "₹",
    pound: "£",
    euro: "€",
  };
  return body
    .replace(/<!--[\s\S]*?(?:-->|$)|<(script|style|head)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, "")
    .replace(/<\/?(?:br|p|div|tr|li|table|h[1-6])\b[^>]*>/gi, "\n")
    .replace(/<\/?(?:td|th)\b[^>]*>/gi, " ")
    .replace(/<[^>]*>/g, "")
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity: string, key: string) => {
      if (!key.startsWith("#")) return entities[key.toLowerCase()] ?? entity;
      const hex = /^#x/i.test(key);
      const code = Number.parseInt(key.slice(hex ? 2 : 1), hex ? 16 : 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity;
    });
}

function monetaryValue(currency: string | null, raw: string) {
  const [whole = "", fraction] = raw.replace(/^[+−-]/, "").split(".");
  if (!parseRupees(whole, { allowZero: true }).ok && !/^\d+$/.test(whole)) return [];
  const decimal = whole.replaceAll(",", "") + (fraction === undefined ? "" : `.${fraction}`);
  const parsed = parseRupees(raw, { allowZero: true });
  return [
    {
      currency,
      decimal,
      paise: currency === "INR" && parsed.ok ? parsed.value : null,
      negative: /^[-−]/.test(raw),
    },
  ];
}

function readMoney(text: string) {
  return [...text.matchAll(new RegExp(moneyPattern, "gi"))].flatMap((match) => {
    const mark = (match[1] ?? match[4] ?? "").toUpperCase();
    const raw = match[2] ?? match[3] ?? "";
    const currency = /^(?:₹|RS\.?|INR)$/.test(mark)
      ? "INR"
      : mark === "€"
        ? "EUR"
        : mark === "£"
          ? "GBP"
          : mark;
    return monetaryValue(currency, raw);
  });
}

function onlyMoney(values: ReturnType<typeof readMoney>) {
  const distinct = new Map(
    values.map((value) => {
      const [whole = "", fraction = ""] = value.decimal.split(".");
      return [
        JSON.stringify([
          value.currency,
          whole.replace(/^0+(?=\d)/, ""),
          fraction.replace(/0+$/, ""),
          value.negative,
        ]),
        value,
      ] as const;
    }),
  );
  return distinct.size === 1 ? [...distinct.values()][0] : undefined;
}

function labelledMoney(text: string, label: RegExp, declaredCurrency: string | null = null) {
  const matches = [
    ...text.matchAll(
      new RegExp(`(?:${label.source})[ \t.:=]*(${moneyPattern}|${numberPattern})`, "gim"),
    ),
  ];
  return matches.flatMap((match) => {
    const raw = match[1] ?? "";
    const explicit = readMoney(raw);
    return explicit.length ? explicit : monetaryValue(declaredCurrency, raw);
  });
}

function extractDate(text: string) {
  const dates = [...text.matchAll(new RegExp(datePattern, "gi"))].map(([raw]) => {
    if (/^\d{4}-/.test(raw)) return extractSmartLocalDate(raw);
    return extractSmartLocalDate(
      raw
        .replace(/(\d)[/-]([a-z]+)[/-](\d)/i, "$1 $2 $3")
        .replace(
          /([ /-])(\d{2})$/,
          (_, separator: string, year: string) => `${separator}20${year}`,
        ),
    );
  });
  return dates.length && dates.every((date) => date === dates[0]) ? dates[0] : undefined;
}

function readClock(raw: string) {
  const match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?$/i.exec(raw);
  if (!match) return;
  const [, hour, minute, seconds = "00", meridiem] = match;
  let h = Number(hour);
  if (Number(minute) > 59 || Number(seconds) > 59 || h > 23) return;
  if (meridiem) {
    if (h < 1 || h > 12) return;
    h = (h % 12) + (meridiem.toLowerCase() === "pm" ? 12 : 0);
  }
  return `${String(h).padStart(2, "0")}:${minute}:${seconds}`;
}

function clean(value: string | undefined, limit: number) {
  return value?.trim().replace(/\s+/g, " ").slice(0, limit) || null;
}

export function extractEmailTransaction(
  sender: string,
  subject: string,
  body: string | null,
  format: string | null,
) {
  const institution = institutionParsers.find((parser) => parser.sender.test(sender));
  const text = transactionEmailText(body ?? "", format).replace(/[\u0000\u00a0]/g, " ");
  // Keep sentence-level labels separate from amounts in signatures, limits and balances.
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const narrative = (line: string) => {
    const detail = line.search(detailLabels);
    return detail < 0 ? line : line.slice(0, detail);
  };
  const activity = lines.filter((line) => transactionVerb.test(narrative(line)));
  const transactionText = activity.map(narrative).join("\n") || narrative(subject);
  const currency =
    lines
      .find((line) => /^(?:transaction\s+)?currency\s*[:=]\s*[a-z]{3}$/i.test(line))
      ?.match(/[a-z]{3}$/i)?.[0]
      ?.toUpperCase() ?? null;
  const primary = labelledMoney(
    text,
    /^[ \t]*(?:transaction\s+)?amount(?:\s+(?:debited|credited))?\s*[:=]/im,
    currency,
  );
  const money = primary.length ? onlyMoney(primary) : onlyMoney(readMoney(transactionText));
  const billing = onlyMoney([
    ...labelledMoney(text, /\b(?:billed|billing|settled|posted)\s+amount\b/i),
    ...labelledMoney(text, /\bINR\s+(?:amount|equivalent)\b/i, "INR"),
  ]);
  const available = onlyMoney(
    labelledMoney(text, /\b(?:available\s+balance|avl\.?\s*bal(?:ance)?|balance\s+available)\b/i),
  );
  const directionText = `${transactionText}\n${narrative(subject)}`;
  const explicitDirection = text
    .match(/^(?:transaction\s+)?(?:type|direction)\s*[:=]\s*(DR|CR|DEBIT|CREDIT|REFUND)\b/im)?.[1]
    ?.toUpperCase();
  const debit =
    explicitDirection === "DR" ||
    explicitDirection === "DEBIT" ||
    /\b(?:debited|debit|spent|charged|purchase|withdrawn|sent|paid to|card.{0,35}used for)\b/i.test(
      directionText.replace(/\bdebit card\b/gi, ""),
    );
  const credit =
    explicitDirection === "CR" ||
    explicitDirection === "CREDIT" ||
    /\b(?:credited|credit|received)\b/i.test(directionText.replace(/\bcredit card\b/gi, ""));
  const refund =
    explicitDirection === "REFUND" ||
    /\b(?:refund(?:ed)?|reversed|reversal|chargeback)\b/i.test(directionText);
  const specialized =
    settlements.test(directionText) ||
    (/\bcard\b/i.test(directionText) &&
      /\bpayment\s+(?:of\s+[^\n]+?\s+)?received\b/i.test(directionText));
  const unsuccessful =
    /\b(?:declined|failed|unsuccessful|cancelled|attempted|was not (?:debited|credited)|pending|pre.authori[sz]ation|will be (?:debited|credited)|scheduled)\b/i.test(
      directionText,
    );
  const direction = refund ? "refund" : debit === credit ? null : debit ? "debit" : "credit";
  let type: EmailTransactionType | null =
    direction === "refund"
      ? "refund"
      : direction === "debit"
        ? "expense"
        : direction === "credit"
          ? "income"
          : null;
  if (type === "income" && /\binterest\b/i.test(directionText)) type = "interest";
  if (type === "income" && /\bdividend\b/i.test(directionText)) type = "dividend";
  if (type === "expense" && /\b(?:fee|tax)\s+(?:was\s+)?(?:charged|debited)\b/i.test(directionText))
    type = "taxAndFee";
  if (specialized || unsuccessful) type = null;

  const fields = lines
    .filter((line) =>
      /^(?:(?:transaction\s+)?(?:date(?:\s*(?:&|and)\s*time)?|time))\s*[:=-]/i.test(line),
    )
    .join("\n");
  const datedText = fields || transactionText;
  const dateSource = fields || new RegExp(datePattern, "i").test(datedText) ? datedText : subject;
  let localDate = extractDate(dateSource);
  if (localDate?.startsWith("0000-")) localDate = undefined;
  const inferredYear =
    !!localDate &&
    [...dateSource.matchAll(new RegExp(datePattern, "gi"))].some(
      ([raw]) => !/^\d{4}-/.test(raw) && /[ /-]\d{2}$/.test(raw),
    );
  const timeMatch = (fields || transactionText).match(
    new RegExp(
      `(?:\\b(?:at|time)\\s*[:=-]?\\s*|${datePattern}[ T,]+)(${timePattern})(?:[ \\t]*(IST|UTC|GMT|Z|[+-]\\d{2}:?\\d{2}|(?:PST|PDT|EST|EDT|CST|CDT|MST|MDT|CET|CEST|BST|SGT|GST|JST|AEST|AEDT)\\b))?`,
      "i",
    ),
  );
  let time = timeMatch?.[1] ? readClock(timeMatch[1]) : undefined;
  const zone = timeMatch?.[2]?.toUpperCase();
  let inferredTimeZone = false;
  if (time && localDate) {
    if (zone && /^(?:UTC|GMT|Z|[+-]\d{2}:?\d{2})$/.test(zone)) {
      const offset = /^(?:UTC|GMT|Z)$/.test(zone)
        ? "Z"
        : zone.length === 5
          ? zone.replace(/(\d{2})$/, ":$1")
          : zone;
      const instant = Date.parse(`${localDate}T${time}${offset}`);
      if (Number.isFinite(instant)) {
        localDate = toLocalDate(instant);
        time = new Date(instant - startOfLocalDayInstant(localDate)).toISOString().slice(11, 19);
      } else time = undefined;
    } else if (zone && zone !== "IST") {
      time = undefined;
    } else {
      inferredTimeZone = !zone;
    }
  }

  const identifiers = [
    ...text.matchAll(
      /\b(credit\s+card|debit\s+card|card|a\/c|acct|account)\s*(?:no\.?|number)?\s*(?:ending\s*(?:in|with)?\s*)?[:#-]?\s*(?:[Xx*•]+[ -]*)*(\d{4})(?![\dXx*•])/gi,
    ),
  ].map((match) => ({
    kind: /^credit/i.test(match[1]!)
      ? ("creditCard" as const)
      : /^debit|a\/c|acct|account/i.test(match[1]!)
        ? ("bank" as const)
        : ("card" as const),
    lastFour: match[2]!,
  }));
  const distinctIdentifiers = [
    ...new Map(identifiers.map((identifier) => [JSON.stringify(identifier), identifier])).values(),
  ];
  const ref = text.match(
    /\b(UPI\s+(?:ref(?:erence)?|txn\s+id)|UTR|RRN|(?:txn|transaction)\s+(?:ref(?:erence)?|id)|(?:ref(?:erence)?|auth(?:ori[sz]ation)?)(?=\s*(?:no\.?|number|code|id|[:#])))[ .:]*(?:no\.?|number|code|id)?[ :#=-]*([A-Z0-9][A-Z0-9/-]{3,63})\b/i,
  );
  const description = clean(
    text.match(/\b(?:narration|description|remarks)\s*[:=-]\s*([^\n]+)/i)?.[1],
    500,
  );
  const merchant = clean(
    text.match(
      /\b(?:merchant(?:\s+name)?|payee|beneficiary|counterparty)\s*[:=-]\s*([^\n,;]+)/i,
    )?.[1] ??
      (institution ? text.match(institution.merchant)?.[1] : undefined) ??
      transactionText.match(
        /\b(?:at|paid\s+to|(?:sent|transferred)\s+to|credited\s+from|received\s+from)\s+([\p{L}][^\n,;]*?)(?=\s+(?:on|using|via|with|from|ref|UPI\s+ref)\b|[\n,;]|$)/iu,
      )?.[1],
    100,
  );

  return {
    parser: institution?.institution ?? "general",
    money: money ?? null,
    billingPaise: billing?.paise && billing.paise > 0 ? billing.paise : null,
    direction: specialized ? ("other" as const) : direction,
    type,
    localDate: localDate ?? null,
    time: time ?? null,
    inferredTimeZone,
    inferredYear,
    merchant,
    identifiers: distinctIdentifiers,
    paymentMethod:
      suggestPaymentMethod(
        `${transactionText}\n${identifiers.some((identifier) => identifier.kind !== "bank") ? "card" : ""}`.toLowerCase(),
      ) ?? null,
    reference: ref?.[2]?.toUpperCase() ?? null,
    referenceKind: ref?.[1]
      ? /^(?:UTR|UPI|RRN)/i.test(ref[1])
        ? ("network" as const)
        : /^auth/i.test(ref[1])
          ? ("authorization" as const)
          : ("transaction" as const)
      : null,
    available: available ?? null,
    description,
    restriction: unsuccessful
      ? ("unsuccessful" as const)
      : specialized
        ? ("specialized" as const)
        : null,
  };
}
