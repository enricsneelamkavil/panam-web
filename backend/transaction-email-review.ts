import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { addDays } from "../src/domain/dates";

import { startOfLocalDayInstant } from "../src/domain/dates";
import { extractEmailTransaction } from "../src/domain/import/emailTransaction";
import type { Account, Transaction } from "../src/domain/models/entities";
import { isIncomeLike } from "../src/domain/models/enums";
import { isPaise } from "../src/domain/money";
import { applyTransaction } from "../src/domain/services/balance";
import { PAYMENT_METHODS, isPaymentMethodCompatible } from "../src/domain/services/payment-method";
import { sortedStringify } from "../src/data/backup/json";
import { payloadSchema } from "../src/data/backup/v2";
import type { Change } from "../src/data/cloud/sync";
import {
  emailDraft,
  emailExtraction,
  reviewInput,
  type EmailDraft,
  type EmailExtraction,
  type EmailReview,
  type EmailReviews,
  type ReviewInput,
  type ReviewOutcome,
} from "../src/lib/transaction-email-review";
import { HttpError } from "./auth";
import { withOwner } from "./db";
import {
  checkImportApprovalReceipt,
  commitImportEvidenceLink,
  commitWorkspaceCommand,
} from "./sync";
import {
  checkApprovalRetry,
  ledgerMatchLinkable,
  networkReferenceMatches,
  resolveDuplicateDecision,
} from "./reconciliation";
import {
  decode,
  digest,
  lockWorkspace,
  readBoundedJson,
  receipt,
  workspaceCheckpoint,
} from "./workspace";

type Source = {
  id: string;
  sender: string;
  subject: string;
  received_at: Date;
  body_format: "plain" | "html" | null;
  targets: string[];
};

type StoredReview = {
  version: string;
  extraction: EmailExtraction | null;
  confirmed: EmailDraft | null;
  decision: "imported" | "ignored" | null;
  transaction_id: string | null;
  linked_existing: boolean;
};

type Context = {
  accounts: Account[];
  categories: EmailReviews["categories"];
  workspaceReady: boolean;
};
type Selection = Extract<ReviewInput, { operation: "approve" }>["candidates"][number];
const pageSize = 20;
const normalizeName = (value: string) => value.trim().replace(/\s+/g, " ").toLowerCase();

const fromSources = `
  FROM panam.email_import_messages m
  JOIN LATERAL (
    SELECT coalesce(array_agg(DISTINCT t.target_id::text) FILTER (WHERE t.target_id IS NOT NULL), '{}') AS targets
    FROM panam.email_import_matches x
    JOIN panam.email_import_tasks t USING (owner_id, run_id, rule_id)
    WHERE x.owner_id=m.owner_id AND x.message_id=m.id
    HAVING count(*) > 0
  ) rules ON true`;

async function context(client: PoolClient): Promise<Context> {
  const accounts = await client.query<{
    row: Record<string, unknown>;
    logo: string | null;
    card: string | null;
  }>(
    `SELECT to_jsonb(a) AS row, logo.object_id AS logo, card.object_id AS card
     FROM panam.accounts a
     LEFT JOIN panam.account_artwork logo ON logo.owner_id=a.owner_id AND logo.account_id=a.id AND logo.role='logo'
     LEFT JOIN panam.account_artwork card ON card.owner_id=a.owner_id AND card.account_id=a.id AND card.role='card'
     WHERE a.deleted_at_ms IS NULL AND a.type IN ('bank','creditCard') ORDER BY a.name,a.id`,
  );
  const categories = await client.query<Context["categories"][number]>(
    "SELECT id, name FROM panam.categories WHERE deleted_at_ms IS NULL ORDER BY name,id",
  );
  return {
    accounts: accounts.rows.map(
      ({ row, logo, card }) =>
        payloadSchema.shape.accounts.element.parse({
          ...decode(row),
          ...(logo && { logoImage: logo }),
          ...(card && { cardArtwork: card }),
        }) as Account,
    ),
    categories: categories.rows,
    workspaceReady: !!(await receipt(client)),
  };
}

async function storedReview(
  client: PoolClient,
  owner: string,
  source: Source,
): Promise<StoredReview> {
  const sql =
    "SELECT version, extraction, confirmed, decision, transaction_id, linked_existing FROM panam.transaction_email_reviews WHERE message_id=$1";
  const existing = (await client.query<StoredReview>(sql, [source.id])).rows[0];
  if (existing) return existing;
  // Source removal locks the message before clearing its body and review excerpt.
  // Read the body again under a shared lock before deriving any persisted evidence.
  const current = (
    await client.query<{ body: string | null; body_format: Source["body_format"] }>(
      "SELECT body,body_format FROM panam.email_import_messages WHERE id=$1 FOR SHARE",
      [source.id],
    )
  ).rows[0];
  let extraction: EmailExtraction | null = null;
  try {
    extraction = emailExtraction.parse(
      extractEmailTransaction(
        source.sender,
        source.subject,
        current?.body ?? null,
        current?.body_format ?? null,
      ),
    );
  } catch {
    // Keep the source available for manual correction. Parser errors can include source text.
  }
  await client.query(
    `INSERT INTO panam.transaction_email_reviews (owner_id,message_id,extraction)
     VALUES ($1,$2,$3) ON CONFLICT (owner_id,message_id) DO NOTHING`,
    [owner, source.id, extraction],
  );
  return (await client.query<StoredReview>(sql, [source.id])).rows[0]!;
}

async function suggestions(
  client: PoolClient,
  source: Source,
  extraction: EmailExtraction | null,
  ctx: Context,
) {
  const method = extraction?.paymentMethod ?? null;
  const accounts = ctx.accounts.filter(
    (account) => !method || isPaymentMethodCompatible(method, account),
  );
  const targetIds = source.targets.filter((id) => accounts.some((account) => account.id === id));
  const identifiers = extraction?.identifiers ?? [];
  const identifierMatches = accounts
    .filter((account) =>
      identifiers.some(
        (identifier) =>
          account.lastFourDigits === identifier.lastFour &&
          (identifier.kind === "card" || account.type === identifier.kind),
      ),
    )
    .map(({ id }) => id);
  const merchant = extraction?.merchant;
  const history = merchant
    ? (
        await client.query<{ account_id: string | null; category_id: string | null }>(
          `SELECT DISTINCT account_id, category_id FROM panam.transactions
     WHERE deleted_at_ms IS NULL AND lower(regexp_replace(btrim(merchant_name), '[[:space:]]+', ' ', 'g'))=$1
       AND type=$2 AND NOT is_lending_repayment AND NOT is_card_payment_settlement`,
          [normalizeName(merchant), extraction.type],
        )
      ).rows
    : [];
  let accountId: string | null = null;
  let accountSuggestion: EmailReview["accountSuggestion"] = null;
  if (
    identifiers.length > 1 ||
    identifierMatches.length > 1 ||
    source.targets.length > 1 ||
    (identifiers.length && !identifierMatches.length && targetIds.length) ||
    (identifierMatches[0] && targetIds[0] && identifierMatches[0] !== targetIds[0])
  ) {
    accountSuggestion = "ambiguous";
  } else if (identifierMatches[0]) {
    accountId = identifierMatches[0];
    accountSuggestion = "identifier";
  } else if (targetIds[0]) {
    accountId = targetIds[0];
    accountSuggestion = "rule";
  } else if (!identifiers.length && !source.targets.length) {
    const historical = [...new Set(history.map((row) => row.account_id))].filter((id) =>
      accounts.some((account) => account.id === id),
    );
    if (historical.length === 1) {
      accountId = historical[0] ?? null;
      accountSuggestion = "history";
    } else if (historical.length > 1) {
      accountSuggestion = "ambiguous";
    }
  }

  const historyCategories = [...new Set(history.map((row) => row.category_id))].filter((id) =>
    ctx.categories.some((category) => category.id === id),
  );
  const namedCategories = ctx.categories.filter(
    ({ name }) =>
      name &&
      [merchant, extraction?.description].some(
        (value) => value && normalizeName(value) === normalizeName(name),
      ),
  );
  const categoryId =
    historyCategories.length === 1
      ? (historyCategories[0] ?? null)
      : !historyCategories.length && namedCategories.length === 1
        ? namedCategories[0]!.id
        : null;
  const categorySuggestion = categoryId
    ? historyCategories.length === 1
      ? ("history" as const)
      : ("name" as const)
    : null;
  const sourcePaise = extraction?.money?.paise;
  const extractedAmount =
    sourcePaise && sourcePaise < 0 && extraction.direction === "debit" ? -sourcePaise : sourcePaise;
  const amountMinor =
    (extractedAmount && extractedAmount > 0 ? extractedAmount : null) ??
    extraction?.billingPaise ??
    null;
  const account = accounts.find(({ id }) => id === accountId);
  const draft: EmailDraft = {
    amountMinor,
    type: extraction?.type ?? null,
    localDate: extraction?.localDate ?? null,
    time: extraction?.time ?? null,
    merchantName: merchant ?? "",
    note: extraction?.description ?? merchant ?? "",
    accountId,
    categoryId,
    paymentMethod: method ?? (account?.type === "creditCard" ? "card" : null),
  };
  return { draft, accountSuggestion, categorySuggestion };
}

function issue(draft: EmailDraft, extraction: EmailExtraction | null, ctx: Context): string | null {
  if (extraction?.restriction === "specialized")
    return "Record this using the applicable transfer, card payment, cash withdrawal or repayment workflow.";
  if (extraction?.restriction === "unsuccessful")
    return "This email describes an unsuccessful or unposted transaction.";
  if (!draft.amountMinor)
    return extraction?.money?.currency && extraction.money.currency !== "INR"
      ? "Enter the actual INR posting amount from your account."
      : "Enter the INR amount.";
  if (!draft.type || !draft.localDate) return "Confirm the transaction type and date.";
  const account = ctx.accounts.find(({ id }) => id === draft.accountId);
  if (!account) return "Choose an existing bank account or credit card.";
  if (draft.paymentMethod && !isPaymentMethodCompatible(draft.paymentMethod, account))
    return "Choose a payment method compatible with this account.";
  if (!ctx.categories.some(({ id }) => id === draft.categoryId))
    return "Choose an existing category.";
  if (!ctx.workspaceReady) return "Set up the cloud workspace before approving imports.";
  return null;
}

function referenceIdentity(source: Source, extraction: EmailExtraction | null) {
  if (!extraction?.reference || extraction.referenceKind === "authorization") return null;
  const scope =
    extraction.referenceKind === "network"
      ? "network"
      : extraction.parser === "general"
        ? source.sender.toLowerCase()
        : extraction.parser;
  return { scope, reference: extraction.reference };
}

function referenceKey(identity: ReturnType<typeof referenceIdentity>, draft: EmailDraft) {
  if (!identity || !draft.accountId || !draft.localDate || !draft.type || !draft.amountMinor)
    return null;
  return digest(
    JSON.stringify([
      identity.scope,
      identity.reference,
      draft.accountId,
      draft.localDate,
      draft.type === "refund" ? "refund" : isIncomeLike(draft.type) ? "credit" : "debit",
      draft.amountMinor,
    ]),
  );
}

async function duplicates(
  client: PoolClient,
  source: Source,
  extraction: EmailExtraction | null,
  draft: EmailDraft,
) {
  const identity = referenceIdentity(source, extraction);
  const key = referenceKey(identity, draft);
  const knownReferenceTransactions =
    key && draft.localDate
      ? (
          await client.query<{ transaction_id: string }>(
            "SELECT DISTINCT transaction_id FROM panam.transaction_email_reviews WHERE reference_key=ANY($1::text[]) ORDER BY transaction_id",
            [
              [-1, 0, 1].map((offset) =>
                referenceKey(identity, { ...draft, localDate: addDays(draft.localDate!, offset) }),
              ),
            ],
          )
        ).rows.map(({ transaction_id }) => transaction_id)
      : [];
  const nearby =
    draft.accountId && draft.amountMinor && draft.localDate
      ? (
          await client.query<
            EmailReview["matches"][number] & {
              revision: string;
              count: number;
              latest: string;
              account_id: string | null;
              type: string;
              is_special: boolean;
            }
          >(
            `SELECT t.id, t.amount_minor::text AS "amountMinor", t.local_date::text AS "localDate",
        coalesce(nullif(t.merchant_name,''), nullif(t.note,''), t.type::text) AS name,
        EXISTS (SELECT 1 FROM panam.transaction_email_reviews r WHERE r.owner_id=t.owner_id AND r.transaction_id=t.id) AS imported,
        t.revision,t.account_id,t.type,
        (t.is_lending_repayment OR t.is_card_payment_settlement) AS is_special,
        count(*) OVER()::integer AS count, max(t.revision) OVER() AS latest
       FROM panam.transactions t
       WHERE t.deleted_at_ms IS NULL AND t.amount_minor > 0 AND (
         (t.local_date BETWEEN $1::date - 1 AND $1::date + 1 AND (
           ((t.account_id=$2 OR t.to_account_id=$2) AND t.amount_minor=$3) OR
           ($4<>'' AND lower(regexp_replace(btrim(t.merchant_name), '[[:space:]]+', ' ', 'g'))=$4
             AND (t.amount_minor=$3 OR
               ((t.account_id=$2 OR t.to_account_id=$2) AND abs(t.amount_minor-$3::bigint)<=100)))
         )) OR ($5::text IS NOT NULL AND t.id IN (
           SELECT r.transaction_id FROM panam.transaction_email_reviews r
           JOIN panam.email_import_messages m ON m.owner_id=r.owner_id AND m.id=r.message_id
           WHERE r.reference_key IS NOT NULL AND r.confirmed->>'accountId'=$2
             AND r.extraction->>'reference'=$5 AND CASE
               WHEN r.extraction->>'referenceKind'='network' THEN 'network'
               WHEN r.extraction->>'parser'='general' THEN lower(m.sender)
               ELSE r.extraction->>'parser' END=$6
         ))
       )
       ORDER BY (t.id=ANY($7::text[])) DESC, (t.amount_minor=$3) DESC, t.local_date, t.id LIMIT 10`,
            [
              draft.localDate,
              draft.accountId,
              draft.amountMinor,
              normalizeName(draft.merchantName),
              identity?.reference ?? null,
              identity?.scope ?? null,
              knownReferenceTransactions,
            ],
          )
        ).rows
      : [];
  const conflictingReferences =
    identity && identity.scope !== "network" && nearby.length
      ? new Set(
          (
            await client.query<{ transaction_id: string }>(
              `SELECT DISTINCT r.transaction_id FROM panam.transaction_email_reviews r
         JOIN panam.email_import_messages m ON m.owner_id=r.owner_id AND m.id=r.message_id
         WHERE r.transaction_id=ANY($1::text[]) AND r.decision='imported'
           AND r.extraction->>'reference' <> $2
           AND CASE
             WHEN r.extraction->>'referenceKind'='authorization' THEN NULL
             WHEN r.extraction->>'referenceKind'='network' THEN 'network'
             WHEN r.extraction->>'parser'='general' THEN lower(m.sender)
             ELSE r.extraction->>'parser' END=$3`,
              [nearby.map(({ id }) => id), identity.reference, identity.scope],
            )
          ).rows.map(({ transaction_id }) => transaction_id),
        )
      : new Set<string>();
  const compatible = new Set(
    nearby
      .filter(
        ({ account_id, amountMinor, localDate, type, is_special }) =>
          !!draft.accountId &&
          !!draft.amountMinor &&
          !!draft.localDate &&
          !!draft.type &&
          ledgerMatchLinkable(
            {
              accountId: draft.accountId,
              amountMinor: draft.amountMinor,
              localDate: draft.localDate,
              direction: isIncomeLike(draft.type) ? "credit" : "debit",
            },
            {
              account_id,
              type,
              is_special,
              amount_minor: String(amountMinor),
              local_date: localDate,
            },
          ),
      )
      .map(({ id }) => id),
  );
  const network = await networkReferenceMatches(
    client,
    [...compatible],
    identity?.scope === "network" ? digest(identity.reference) : undefined,
  );
  const referenceTransactions = [
    ...new Set([...knownReferenceTransactions, ...network.matching]),
  ].sort();
  const matches = nearby.map(({ id, amountMinor, localDate, name, imported }) => ({
    id,
    amountMinor: Number(amountMinor),
    localDate,
    name: name.slice(0, 150),
    imported,
    linkable:
      compatible.has(id) &&
      (!referenceTransactions.length || referenceTransactions.includes(id)) &&
      !conflictingReferences.has(id) &&
      !network.conflicting.has(id),
  }));
  const { count = 0, latest = "" } = nearby[0] ?? {};
  const token = nearby.length
    ? digest(
        sortedStringify([
          source.id,
          draft,
          referenceTransactions,
          count,
          latest,
          nearby.map(({ id, revision }, index) => [id, revision, matches[index]!.linkable]),
        ]),
      )
    : null;
  return { referenceTransactions, key, matches, token, count };
}

export function transactionEmailReview(db: Pool) {
  return {
    list(owner: string, offset: number): Promise<EmailReviews> {
      return withOwner(db, owner, async (client) => {
        const ctx = await context(client);
        const { rows } = await client.query<Source>(
          `SELECT m.id,m.sender,m.subject,m.received_at,m.body_format,rules.targets
           ${fromSources} ORDER BY m.received_at DESC,m.id DESC LIMIT $1 OFFSET $2`,
          [pageSize + 1, offset],
        );
        const reviews: EmailReview[] = [];
        for (const source of rows.slice(0, pageSize)) {
          const stored = await storedReview(client, owner, source);
          const { extraction, confirmed } = stored;
          const suggestion = await suggestions(client, source, extraction, ctx);
          const draft = confirmed ?? suggestion.draft;
          const problem = issue(draft, extraction, ctx);
          const duplicate = stored.decision
            ? null
            : await duplicates(client, source, extraction, draft);
          const status =
            stored.decision ??
            (duplicate?.referenceTransactions.length
              ? "duplicate"
              : duplicate?.matches.length
                ? "possible_duplicate"
                : !extraction && !confirmed
                  ? "failed"
                  : problem
                    ? "incomplete"
                    : "pending");
          reviews.push({
            id: source.id,
            version: stored.version,
            sender: source.sender,
            subject: source.subject,
            receivedAt: source.received_at.toISOString(),
            sourceFormat: source.body_format,
            status,
            linkedExisting: stored.linked_existing,
            extraction,
            draft,
            confirmed: !!confirmed,
            accountSuggestion: suggestion.accountSuggestion,
            categorySuggestion: suggestion.categorySuggestion,
            matches: duplicate?.matches ?? [],
            duplicateToken: duplicate?.token ?? null,
            matchCount: duplicate?.count ?? 0,
            transactionId:
              stored.transaction_id ??
              (duplicate?.referenceTransactions.length === 1
                ? duplicate.referenceTransactions[0]!
                : null),
            canApprove:
              !!confirmed &&
              !problem &&
              !stored.decision &&
              !duplicate?.referenceTransactions.length,
            problem: stored.decision ? null : problem,
          });
        }
        return {
          reviews,
          more: rows.length > pageSize,
          accounts: ctx.accounts.map((account) => ({
            id: account.id,
            name: account.name,
            type: account.type as "bank" | "creditCard",
            ...(account.lastFourDigits && { lastFourDigits: account.lastFourDigits }),
            methods: PAYMENT_METHODS.filter((method) => isPaymentMethodCompatible(method, account)),
          })),
          categories: ctx.categories,
        };
      });
    },

    async source(owner: string, id: string) {
      return withOwner(db, owner, async (client) => {
        const row = (
          await client.query(
            `SELECT m.id,m.sender,m.subject,m.received_at AS "receivedAt",m.body,m.body_format AS "bodyFormat",
            encode(a.sha256,'hex') AS sha256,a.filename
           FROM panam.email_import_attachments a JOIN panam.email_import_messages m
             ON m.owner_id=a.owner_id AND m.id=a.message_id
           WHERE a.id=$1`,
            [id],
          )
        ).rows[0];
        if (!row) throw new HttpError(404, "Statement source not found.");
        const bytes = (
          await client.query<{ bytes: Buffer }>(
            "SELECT bytes FROM panam.email_import_attachments WHERE id=$1",
            [id],
          )
        ).rows[0]?.bytes;
        if (!bytes || digest(bytes) !== row.sha256)
          throw new HttpError(503, "Statement attachment integrity check failed.");
        return { ...row, bytes: bytes.toString("base64") };
      });
    },

    async decide(owner: string, request: Request): Promise<{ outcomes: ReviewOutcome[] }> {
      const parsed = reviewInput.safeParse(await readBoundedJson(request));
      if (!parsed.success) throw new HttpError(400, "Check the transaction review fields.");
      const input = parsed.data;
      const selections = input.operation === "approve" ? input.candidates : [input];
      const outcomes: ReviewOutcome[] = [];
      for (const selection of selections) {
        try {
          outcomes.push(
            await withOwner(db, owner, async (client) => {
              await lockWorkspace(client, owner);
              const source = (
                await client.query<Source>(
                  `SELECT m.id,m.sender,m.subject,m.received_at,m.body_format,rules.targets
               ${fromSources} WHERE m.id=$1`,
                  [selection.id],
                )
              ).rows[0];
              if (!source) throw new HttpError(404, "Transaction source not found.");
              const stored = await storedReview(client, owner, source);
              if (
                input.operation === "approve" &&
                stored.decision === "imported" &&
                stored.transaction_id
              ) {
                await checkImportApprovalReceipt(
                  client,
                  owner,
                  source.id,
                  approvalHash(selection as Selection),
                  true,
                );
                checkApprovalRetry(
                  stored.transaction_id,
                  stored.linked_existing,
                  (selection as Selection).linkTransactionId,
                );
                return { id: source.id, status: "imported", transactionId: stored.transaction_id };
              }
              if (input.operation === "ignore" && stored.decision === "ignored")
                return { id: source.id, status: "ignored" };
              if (stored.decision || stored.version !== selection.version)
                throw new HttpError(
                  409,
                  "This review changed. Refresh and check the latest version.",
                );
              if (input.operation === "save") {
                await client.query(
                  "UPDATE panam.transaction_email_reviews SET confirmed=$2,version=gen_random_uuid() WHERE message_id=$1",
                  [source.id, input.draft],
                );
                return { id: source.id, status: "saved" };
              }
              if (input.operation === "ignore") {
                await client.query(
                  "UPDATE panam.transaction_email_reviews SET decision='ignored',version=gen_random_uuid() WHERE message_id=$1",
                  [source.id],
                );
                return { id: source.id, status: "ignored" };
              }
              return approve(client, owner, source, stored, selection as Selection);
            }),
          );
        } catch (error) {
          outcomes.push({
            id: selection.id,
            status: "failed",
            message:
              error instanceof HttpError
                ? error.message
                : "Could not complete this review. Refresh and retry.",
          });
        }
      }
      return { outcomes };
    },
  };
}

function approvalHash(selection: Selection) {
  return digest(sortedStringify(["gmail-alert", selection]));
}

async function approve(
  client: PoolClient,
  owner: string,
  source: Source,
  stored: StoredReview,
  selection: Selection,
): Promise<ReviewOutcome> {
  if (!stored.confirmed)
    throw new HttpError(422, "Save confirmed transaction details before approving.");
  const draft = emailDraft.parse(stored.confirmed);
  const ctx = await context(client);
  const problem = issue(draft, stored.extraction, ctx);
  const account = ctx.accounts.find(({ id }) => id === draft.accountId);
  if (
    problem ||
    !draft.amountMinor ||
    !draft.type ||
    !draft.localDate ||
    !draft.categoryId ||
    !account
  )
    throw new HttpError(422, problem ?? "Save confirmed transaction details before approving.");
  const hash = approvalHash(selection);
  await checkImportApprovalReceipt(client, owner, source.id, hash, false);
  const evidence = { kind: "gmail-alert", sourceId: source.id } as const;
  const match = await duplicates(client, source, stored.extraction, draft);
  const target = resolveDuplicateDecision(
    match.token,
    match.matches,
    selection,
    match.referenceTransactions,
  );
  if (target) {
    await commitImportEvidenceLink(client, owner, target, source.id, hash, evidence);
    await recordEmailLink(
      client,
      source.id,
      target,
      true,
      match.referenceTransactions.length ? null : match.key,
    );
    return { id: source.id, status: "imported", transactionId: target };
  }
  const initial = await receipt(client);
  if (!initial) throw new HttpError(409, "Set up the cloud workspace before approving imports.");
  const checkpoint = await workspaceCheckpoint(client, initial.id);
  const id = randomUUID();
  const now = Date.now();
  const transaction = {
    id,
    createdAt: now,
    updatedAt: now,
    deviceId: "financial-imports",
    financialImportEvidence: [evidence],
    amountMinor: draft.amountMinor,
    type: draft.type,
    localDate: draft.localDate,
    occurredAt: draft.time
      ? Date.parse(`${draft.localDate}T${draft.time}+05:30`)
      : startOfLocalDayInstant(draft.localDate),
    note: draft.note,
    accountId: account.id,
    categoryId: draft.categoryId,
    ...(draft.merchantName && { merchantName: draft.merchantName }),
    ...(draft.paymentMethod && { paymentMethod: draft.paymentMethod }),
    isSplit: false,
    isLendingRepayment: false,
    isCardPaymentSettlement: false,
  } satisfies Transaction;
  const updatedAccount = applyTransaction(account, transaction.amountMinor, transaction.type);
  if (!isPaise(updatedAccount.balanceMinor))
    throw new HttpError(422, "The resulting balance exceeds the supported range.");
  payloadSchema.shape.transactions.element.parse(transaction);
  const changes: Change[] = [
    { store: "transactions", id, row: { ...transaction } },
    { store: "accounts", id: account.id, row: { ...updatedAccount } },
  ];
  await commitWorkspaceCommand(
    client,
    owner,
    checkpoint,
    source.id,
    hash,
    changes,
    Buffer.byteLength(JSON.stringify(changes)),
  );
  await recordEmailLink(client, source.id, id, false, match.key);
  return { id: source.id, status: "imported", transactionId: id };
}

async function recordEmailLink(
  client: PoolClient,
  sourceId: string,
  transactionId: string,
  linkedExisting: boolean,
  referenceKey: string | null,
) {
  await client.query(
    `UPDATE panam.transaction_email_reviews
     SET decision='imported',transaction_id=$2,linked_existing=$3,reference_key=$4,version=gen_random_uuid() WHERE message_id=$1`,
    [sourceId, transactionId, linkedExisting, referenceKey],
  );
}
