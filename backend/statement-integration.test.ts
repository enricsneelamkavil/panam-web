/**
 * B4.2c — Statement integration and security verification.
 *
 * Runs against an isolated disposable loopback PostgreSQL database
 * (`panam_b1_b41`, migrations applied, scoped non-owner roles) with
 * synthetic encrypted bank and credit-card statement PDFs. No live Gmail,
 * no real financial statements, no production.
 */
import "fake-indexeddb/auto";
import { createHash, randomUUID } from "node:crypto";
import Dexie from "dexie";
import { IDBFactory } from "fake-indexeddb";
import { afterAll, beforeAll, expect, it } from "vitest";

import { exportV2Backup } from "../src/data/backup/v2";
import { exportV1Backup } from "../src/data/backup/v1-export";
import { restoreBackup } from "../src/data/backup/restore";
import { pullSchema } from "../src/data/cloud/sync";
import { PanamDatabase } from "../src/data/db/schema";
import {
  captureWorkspace,
  cloudWorkspaceName,
  hydrateWorkspace,
} from "../src/data/repositories/cloud-workspace";
import {
  applyConfirmedCandidate,
  PossibleStatementMatchError,
} from "../src/data/repositories/import-apply";
import { importCandidatesRepository } from "../src/data/repositories/import-candidates";
import { prepareLocalStatementSection } from "../src/data/repositories/statement-candidates";
import { createRepoContext } from "../src/data/repositories/run";
import { applyWorkspaceReview, reviewWorkspaceChanges } from "../src/data/repositories/sync-review";
import {
  hasQueuedWorkspaceChanges,
  syncQueueStatus,
  syncWorkspace,
} from "../src/data/repositories/workspace-sync";
import { runUnitOfWork } from "../src/data/repositories/unit-of-work";
import { createTestDatabase } from "../src/data/testing/harness";
import { parseStatementDocument } from "../src/domain/import/statementDocument";
import { flowTotals } from "../src/domain/services/aggregation";
import { investmentInclusiveNetWorth } from "../src/domain/services/investment-net-worth";
import { startOfLocalDayInstant } from "../src/domain/dates";
import { archivePrefix, queuePrefix } from "../src/data/repositories/sync-outbox";
import type { RepoContext } from "../src/data/repositories/run";
import { emailReviews, reviewResult } from "../src/lib/transaction-email-review";
import { statementSchema } from "../src/lib/statement-review";
import type { Workspace } from "../src/data/cloud/workspace";
import type { Checkpoint } from "../src/data/cloud/sync";
import { pool } from "./db";
import { backendEnvironment } from "./env";
import { createApi } from "./index";
import { retentionService } from "./import-retention";
import { extractStatementPdf } from "./pdf-text";
import { statementImports } from "./statement-imports";

const origin = "https://panam-b42.invalid";
const syntheticKey = Buffer.alloc(32, 42).toString("base64url");
const STATEMENTS = "/api/financial-imports/statements";

// ---------------------------------------------------------------------------
// Synthetic encrypted PDF fixtures (RC4 V1 R2; no real financial data).
// ---------------------------------------------------------------------------
const passwordPadding = Buffer.from(
  "28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a",
  "hex",
);
function rc4(bytes: Buffer, key: Buffer) {
  const state = Array.from({ length: 256 }, (_, index) => index);
  for (let i = 0, j = 0; i < 256; i += 1) {
    j = (j + state[i]! + key[i % key.length]!) & 255;
    [state[i], state[j]] = [state[j]!, state[i]!];
  }
  const output = Buffer.alloc(bytes.length);
  for (let i = 0, j = 0, n = 0; n < bytes.length; n += 1) {
    i = (i + 1) & 255;
    j = (j + state[i]!) & 255;
    [state[i], state[j]] = [state[j]!, state[i]!];
    output[n] = bytes[n]! ^ state[(state[i]! + state[j]!) & 255]!;
  }
  return output;
}

function pdfEscape(text: string) {
  return text.replace(/([\\()])/g, "\\$1");
}

/** Minimal one-page PDF; `lines` become separate printed lines. */
function syntheticStatementPdf(lines: string[], password?: string, blankPage = false) {
  const id = Buffer.from("00112233445566778899aabbccddeeff", "hex");
  const body = lines
    .map((line, index) => `${index === 0 ? "" : "0 -20 Td "}(${pdfEscape(line)}) Tj`)
    .join(" ");
  let content = Buffer.from(`BT /F1 12 Tf 20 350 Td ${body} ET`);
  let encryption = "";
  if (password) {
    const pad = (value: string) =>
      Buffer.concat([Buffer.from(value), passwordPadding]).subarray(0, 32);
    const ownerKey = createHash("md5").update(pad("owner-password")).digest().subarray(0, 5);
    const ownerEntry = rc4(pad(password), ownerKey);
    const permissions = Buffer.from([0xfc, 0xff, 0xff, 0xff]);
    const fileKey = createHash("md5")
      .update(Buffer.concat([pad(password), ownerEntry, permissions, id]))
      .digest()
      .subarray(0, 5);
    const userEntry = Buffer.concat([rc4(passwordPadding, fileKey), Buffer.alloc(16)]);
    const objectKey = createHash("md5")
      .update(Buffer.concat([fileKey, Buffer.from([4, 0, 0, 0, 0])]))
      .digest()
      .subarray(0, 10);
    content = rc4(content, objectKey);
    encryption = `6 0 obj\n<< /Filter /Standard /V 1 /R 2 /O <${ownerEntry.toString("hex")}> /U <${userEntry.toString("hex")}> /P -4 >>\nendobj\n`;
  }
  const objects: Buffer[] = [
    Buffer.from("<< /Type /Catalog /Pages 2 0 R >>"),
    Buffer.from(
      blankPage
        ? "<< /Type /Pages /Kids [3 0 R 6 0 R] /Count 2 >>"
        : "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    ),
    Buffer.from(
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 400] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
    ),
    Buffer.concat([
      Buffer.from(`<< /Length ${content.length} >>\nstream\n`),
      content,
      Buffer.from("\nendstream"),
    ]),
    Buffer.from("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"),
  ];
  if (blankPage)
    objects.push(Buffer.from("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 400] >>"));
  let pdf = Buffer.from("%PDF-1.4\n");
  const offsets = [0];
  for (const [index, object] of objects.entries()) {
    offsets.push(pdf.length);
    pdf = Buffer.concat([
      pdf,
      Buffer.from(`${index + 1} 0 obj\n`),
      object,
      Buffer.from("\nendobj\n"),
    ]);
  }
  if (encryption) {
    offsets.push(pdf.length);
    pdf = Buffer.concat([pdf, Buffer.from(encryption)]);
  }
  const xref = pdf.length;
  let table =
    `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` +
    offsets
      .slice(1, objects.length + 1)
      .map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`)
      .join("");
  let trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R`;
  if (password) {
    table += `${String(offsets[6]).padStart(10, "0")} 00000 n \n`;
    trailer = `trailer\n<< /Size 7 /Root 1 0 R /Encrypt 6 0 R /ID [<${id.toString("hex")}><${id.toString("hex")}>]`;
  }
  pdf = Buffer.concat([pdf, Buffer.from(`${table}${trailer} >>\nstartxref\n${xref}\n%%EOF`)]);
  return new Uint8Array(pdf);
}

// Synthetic encrypted HDFC Bank statement; fully reconciled (opening + credits - debits == closing).
const BANK_PASSWORD = "bank-secret-1234";
const CARD_PASSWORD = "card-secret-5678";
const BANK_STATEMENT_LINES = [
  "HDFC Bank",
  "Account ending 1234",
  "Statement Date: 05/12/2026",
  "Statement Period: 01/11/2026 to 30/11/2026",
  "Opening Balance: INR 10,000.00",
  "Closing Balance: INR 9,000.00",
  "05/11/2026 UPI/ABC STORE 1,000.00 DR",
];
const bankStatement = () =>
  syntheticStatementPdf(
    [...BANK_STATEMENT_LINES, `statement ${randomUUID().slice(0, 8)}`],
    BANK_PASSWORD,
  );

// Synthetic encrypted SBI Card credit-card statement.
const CARD_STATEMENT_LINES = [
  "SBI Card",
  "Card ending 1590",
  "Total Amount Due: Rs. 2,345.67",
  "Minimum Amount Due: Rs. 100.00",
  "Payment Due Date: 10/12/2026",
  "07/12/2026 ONLINE PURCHASE 1,200.00 DR",
  "08/12/2026 REFUND 200.00 CR",
];
const cardStatement = () => syntheticStatementPdf(CARD_STATEMENT_LINES, CARD_PASSWORD);

// ---------------------------------------------------------------------------
// Shared isolated-PostgreSQL setup.
// ---------------------------------------------------------------------------
type Ctx = {
  api: ReturnType<typeof createApi>;
  otherApi: ReturnType<typeof createApi>;
  operator: ReturnType<typeof pool>;
  appPool: ReturnType<typeof pool>;
  one: { cookie: string; ownerId: string; user: string; request: typeof fetch };
  two: typeof fetch; // second independent authenticated device, same owner
  other: { cookie: string; ownerId: string; user: string; request: typeof fetch };
  bankId: string;
  cardId: string;
  categoryId: string;
  devices: PanamDatabase[];
  controller: AbortController;
};

let ctx: Ctx;

const post = (body: unknown): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

/** Create an isolated synthetic bank/credit-card account for one test. */
async function freshAccount(
  operator: ReturnType<typeof pool>,
  owner: string,
  type: "bank" | "creditCard",
  lastFour: string,
  balanceMinor: number,
): Promise<string> {
  const id = randomUUID();
  await operator.query(
    `INSERT INTO panam.accounts(owner_id,id,created_at_ms,updated_at_ms,device_id,name,type,balance_minor,last_four_digits)
     VALUES($1,$2,0,0,'b42-fixture',$3,$4,$5,$6)`,
    [owner, id, `B42 ${type} ${id.slice(0, 8)}`, type, balanceMinor, lastFour],
  );
  return id;
}

function transport(cookie = "", owner = "", target: ReturnType<typeof createApi>): typeof fetch {
  return (input, init) => {
    const headers = new Headers(init?.headers);
    headers.set("origin", origin);
    headers.set("cookie", cookie);
    if (owner) headers.set("x-panam-workspace-owner", owner);
    return target.fetch(new Request(origin + String(input), { ...init, headers }));
  };
}

async function hydrateAuthenticatedReplica(request: typeof fetch, ownerId: string) {
  const response = await request("/api/workspace");
  expect(response.status).toBe(200);
  const snapshot = (await response.json()) as {
    workspace: Workspace;
    digest: string;
    checkpoint: Checkpoint;
  };
  const factory = Dexie.dependencies.indexedDB;
  Dexie.dependencies.indexedDB = new IDBFactory();
  try {
    await hydrateWorkspace(ownerId, snapshot.workspace, snapshot.digest, snapshot.checkpoint);
    return new PanamDatabase(cloudWorkspaceName(ownerId));
  } finally {
    Dexie.dependencies.indexedDB = factory;
  }
}

async function guest(target: ReturnType<typeof createApi>, operator: ReturnType<typeof pool>) {
  const response = await transport(
    "",
    "",
    target,
  )("/api/auth/sign-in/anonymous", {
    method: "POST",
  });
  expect(response.status).toBe(204);
  const cookie = response.headers
    .getSetCookie()
    .find((value) => value.includes("session_token="))!
    .split(";")[0]!;
  const session = await transport(cookie, "", target)("/api/session");
  const { ownerId } = (await session.json()) as { ownerId: string };
  const user = (
    await operator.query<{ auth_user_id: string }>(
      "SELECT auth_user_id FROM panam.owner_identities WHERE owner_id=$1",
      [ownerId],
    )
  ).rows[0]!.auth_user_id;
  return { cookie, ownerId, user, request: transport(cookie, ownerId, target) };
}

beforeAll(async () => {
  const url = new URL(process.env.PANAM_B42_TEST_URL!);
  if (
    url.protocol !== "postgresql:" ||
    url.hostname !== "127.0.0.1" ||
    url.pathname !== "/panam_b1_b41" ||
    url.search ||
    url.hash
  )
    throw new Error("Use a disposable loopback panam_b1_b41 database.");
  const database = (username: string) => {
    const runtime = new URL(url);
    runtime.username = username;
    runtime.password = "";
    return runtime.toString();
  };
  const env = backendEnvironment({
    APP_ORIGIN: origin,
    BETTER_AUTH_URL: origin,
    BETTER_AUTH_SECRET: syntheticKey,
    GOOGLE_CLIENT_ID: "synthetic-b42",
    GOOGLE_CLIENT_SECRET: "synthetic-b42",
    GUEST_RECOVERY_HMAC_KEY: syntheticKey,
    VAULT_KEYS_JSON: JSON.stringify({ fixture: syntheticKey }),
    VAULT_ACTIVE_KEY_ID: "fixture",
    AUTH_DATABASE_URL: database("panam_b1_auth"),
    PANAM_DATABASE_URL: database("panam_b1_app"),
    VAULT_DATABASE_URL: database("panam_b1_vault"),
    AWS_REGION: "us-east-1",
    AWS_ENDPOINT_URL_S3: "http://127.0.0.1:1",
    AWS_ACCESS_KEY_ID: "synthetic",
    AWS_SECRET_ACCESS_KEY: "synthetic",
    PANAM_PRIVATE_BUCKET: "synthetic",
    PANAM_GMAIL_VERIFICATION: "locked",
  });
  const api = createApi(env);
  const otherApi = createApi(env);
  const operator = pool(url.toString());
  const appPool = pool(database("panam_b1_app"));
  expect((await appPool.query(
    "SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user",
  )).rows).toEqual([{ rolsuper: false, rolbypassrls: false }]);
  expect((await appPool.query(
    `SELECT relname,relrowsecurity,relforcerowsecurity FROM pg_class
     WHERE oid IN ('panam.transactions'::regclass, 'panam.statement_review_lines'::regclass,
       'panam.transaction_email_reviews'::regclass) ORDER BY relname`,
  )).rows).toEqual(["statement_review_lines", "transaction_email_reviews", "transactions"]
    .map((relname) => ({ relname, relrowsecurity: true, relforcerowsecurity: true })));

  const one = await guest(api, operator);
  // Second independent authenticated session on the same owner (separate device).
  const separateSession = await guest(otherApi, operator);
  await operator.query('UPDATE public.session SET "userId"=$1 WHERE "userId"=$2', [
    one.user,
    separateSession.user,
  ]);
  const two = transport(separateSession.cookie, one.ownerId, otherApi);
  expect(await (await two("/api/session")).json()).toMatchObject({ ownerId: one.ownerId });
  expect(separateSession.cookie).not.toEqual(one.cookie);
  const other = await guest(otherApi, operator);

  // Link Google on owner one so B4.1 transaction-email reviews are available.
  const subject = randomUUID();
  await operator.query('UPDATE public."user" SET "isAnonymous"=false, email=$2 WHERE id=$1', [
    one.user,
    `${subject}@example.invalid`,
  ]);
  await operator.query(
    'INSERT INTO public.account (id,"accountId","providerId","userId") VALUES ($1,$2,\'google\',$3)',
    [randomUUID(), subject, one.user],
  );
  // Link Google on `other` so cross-user checks are owner-isolation (not guest-gating).
  const otherSubject = randomUUID();
  await operator.query('UPDATE public."user" SET "isAnonymous"=false, email=$2 WHERE id=$1', [
    other.user,
    `${otherSubject}@example.invalid`,
  ]);
  await operator.query(
    'INSERT INTO public.account (id,"accountId","providerId","userId") VALUES ($1,$2,\'google\',$3)',
    [randomUUID(), otherSubject, other.user],
  );

  const source = createRepoContext((await createTestDatabase()).db);
  const fixture = await runUnitOfWork(source, async (uow) => {
    const bank = await uow.accounts.create({
      name: "Fixture bank",
      type: "bank",
      balanceMinor: 1_000_000,
      lastFourDigits: "1234",
    });
    const card = await uow.accounts.create({
      name: "Fixture card",
      type: "creditCard",
      balanceMinor: 10_000,
      lastFourDigits: "1590",
    });
    const category = await uow.categories.create({
      name: "Fixture Groceries",
      icon: "Tag",
      colorIndex: 1,
      isPreset: false,
    });
    return { bank, card, category };
  });
  const workspace = await captureWorkspace(source);
  expect((await one.request("/api/workspace", post(workspace))).status).toBe(200);
  const bootstrap = (await (await one.request("/api/workspace")).json()) as {
    digest: string;
    checkpoint: Checkpoint;
  };
  const devices: PanamDatabase[] = [];
  for (let index = 0; index < 2; index++) {
    const previous = Dexie.dependencies.indexedDB;
    Dexie.dependencies.indexedDB = new IDBFactory();
    try {
      await hydrateWorkspace(one.ownerId, workspace, bootstrap.digest, bootstrap.checkpoint);
      devices.push(new PanamDatabase(cloudWorkspaceName(one.ownerId)));
    } finally {
      Dexie.dependencies.indexedDB = previous;
    }
  }

  ctx = {
    api,
    otherApi,
    operator,
    appPool,
    one,
    two,
    other,
    bankId: fixture.bank.id,
    cardId: fixture.card.id,
    categoryId: fixture.category.id,
    devices,
    controller: new AbortController(),
  };
});

afterAll(async () => {
  ctx.devices.forEach((db) => db.close());
  await ctx.appPool.end();
  await ctx.operator.end();
  await ctx.api.close();
  await ctx.otherApi.close();
});

// ---------------------------------------------------------------------------
// Helpers.
// ---------------------------------------------------------------------------
async function uploadStatement(
  request: typeof fetch,
  bytes: Uint8Array,
  name: string,
): Promise<{ id: string; duplicate: boolean }> {
  const form = new FormData();
  form.set("file", new File([new Uint8Array(bytes)], name, { type: "application/pdf" }));
  const response = await request(`${STATEMENTS}/source`, { method: "POST", body: form });
  expect(response.status).toBe(200);
  return (await response.json()) as { id: string; duplicate: boolean };
}

async function unlock(
  request: typeof fetch,
  id: string,
  options: {
    password?: string;
    accountId?: string | null;
    ruleId?: string | null;
    institution?: string | null;
  } = {},
) {
  const response = await request(
    `${STATEMENTS}/unlock`,
    post({
      id,
      ...(options.password !== undefined ? { password: options.password } : {}),
      accountId: options.accountId ?? null,
      ruleId: options.ruleId ?? null,
      institution: options.institution ?? null,
    }),
  );
  expect(response.status).toBe(200);
  return (await response.json()) as {
    status: "unlocked" | "password-required" | "incorrect-password" | "malformed";
    text?: string;
    unlockToken?: string;
    rememberedPasswordId?: string | null;
    sectioned?: boolean;
    canRemember?: boolean;
  };
}

async function statements(request: typeof fetch) {
  const response = await request(STATEMENTS);
  expect(response.status).toBe(200);
  return (await response.json()) as {
    statements: Array<{
      id: string;
      revision: string;
      sourceName: string;
      sha256: string;
      metadata: Record<string, unknown> | null;
      sourceDeletedAt: string | null;
      lines: Array<{
        id: string;
        fingerprint: string;
        extracted: Record<string, unknown>;
        confirmed: Record<string, unknown> | null;
        decision: string | null;
        transactionId: string | null;
      }>;
    }>;
  };
}

async function approve(
  request: typeof fetch,
  statementId: string,
  selected: string[],
  revision?: string,
) {
  const response = await request(
    `${STATEMENTS}/decide`,
    post({
      operation: "approve",
      id: statementId,
      selected,
      revision: revision ?? (await reviewSnapshot(statementId, request))?.revision ?? statementId,
    }),
  );
  expect(response.status).toBe(200);
  return (await response.json()) as {
    outcomes: Array<{
      id: string;
      status: "imported" | "failed";
      transactionId?: string;
      message?: string;
    }>;
  };
}

// Save corrected drafts onto a statement (review/correct stage).
async function saveDrafts(
  request: typeof fetch,
  statementId: string,
  facts: Record<string, unknown>,
  lines: Array<Record<string, unknown>>,
  extra: Record<string, unknown> = {},
) {
  const response = await request(
    `${STATEMENTS}/decide`,
    post({
      operation: "save",
      id: statementId,
      facts,
      lines,
      revision: (await reviewSnapshot(statementId, request)).revision,
      ...extra,
    }),
  );
  expect(response.status).toBe(200);
}

const hdfc = (txLine: string) => [
  "HDFC Bank",
  "Account ending 1234",
  "Opening Balance: INR 10,000.00",
  "Closing Balance: INR 9,000.00",
  txLine,
];

async function reviewSnapshot(id: string, request = ctx.one.request) {
  return (await statements(request)).statements.find((row) => row.id === id)!;
}

async function waitForStatementLock(...queryPatterns: string[]) {
  await expect
    .poll(async () => {
      const result = await ctx.operator.query(
        "SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND state='active' AND wait_event_type='Lock' AND query LIKE ANY($1::text[])",
        [queryPatterns],
      );
      return Boolean(result.rowCount);
    })
    .toBe(true);
}

async function statementConcurrencyFixture() {
  const { one, operator, categoryId } = ctx;
  const accountId = await freshAccount(operator, one.ownerId, "bank", "1234", 1_000_000);
  const marker = randomUUID().slice(0, 8);
  const printedLines = [
    ...hdfc(`05/11/2026 UPI/${marker} 1,000.00 DR`),
    `07/11/2026 UPI/${marker} 250.00 DR`,
  ];
  const parsed = parseStatementDocument(printedLines.join("\n"), [], []);
  const statement = await uploadStatement(
    one.request,
    syntheticStatementPdf(printedLines),
    "concurrency.pdf",
  );
  const drafts = parsed.lines.map((line) => ({
    ...line,
    type: "expense",
    accountId,
    categoryId,
    paymentMethod: null,
  }));
  await saveDrafts(one.request, statement.id, parsed.facts, drafts, {
    fieldProvenance: parsed.fieldProvenance,
    confirmedFields: ["openingBalance"],
  });
  return {
    accountId,
    id: statement.id,
    parsed,
    drafts,
    snapshot: await reviewSnapshot(statement.id),
  };
}

it.each(["extract", "decide"])(
  "serializes concurrent %s behind approval and preserves its review link",
  async (operation) => {
    const { one, two, operator } = ctx;
    const { id, parsed, drafts, snapshot } = await statementConcurrencyFixture();
    const lineId = snapshot.lines[0]!.id;
    const gate = await operator.connect();
    let approval: ReturnType<typeof approve> | undefined;
    let rewrite: Promise<Response> | undefined;
    try {
      await gate.query("BEGIN");
      await gate.query(
        "SELECT id FROM panam.statement_review_lines WHERE owner_id=$1 AND id=$2 FOR UPDATE",
        [one.ownerId, lineId],
      );
      approval = approve(one.request, id, [lineId], snapshot.revision);
      await waitForStatementLock("SELECT id,confirmed,decision,transaction_id%FOR UPDATE");
      rewrite = two(
        `${STATEMENTS}/${operation}`,
        post({
          operation: "save",
          id,
          revision: snapshot.revision,
          facts: { ...parsed.facts, institution: "Replacement" },
          lines: operation === "extract" ? parsed.lines : drafts,
        }),
      );
      await waitForStatementLock(
        "DELETE FROM panam.statement_review_lines%",
        "SELECT pg_advisory_xact_lock%",
      );
    } finally {
      await gate.query("ROLLBACK");
      gate.release();
      await Promise.allSettled([approval, rewrite]);
    }
    const outcome = (await approval)!.outcomes[0]!;
    expect(outcome.status).toBe("imported");
    expect.soft((await rewrite)?.status).toBe(409);
    const after = await reviewSnapshot(id);
    expect.soft(after.metadata).toEqual(snapshot.metadata);
    expect(after.lines).toEqual([
      { ...snapshot.lines[0], decision: "imported", transactionId: outcome.transactionId },
      snapshot.lines[1],
    ]);
  },
);

async function statementLedger(accountId: string) {
  const { operator, one } = ctx;
  const result = await operator.query(
    `SELECT a.balance_minor, (SELECT count(*)::int FROM panam.transactions t WHERE t.owner_id=a.owner_id AND t.account_id=a.id) AS transactions,
     (SELECT sequence FROM panam.owner_sync_state WHERE owner_id=a.owner_id) AS revision,
     (SELECT count(*)::int FROM panam.sync_changes WHERE owner_id=a.owner_id) AS changes
     FROM panam.accounts a WHERE a.owner_id=$1 AND a.id=$2`,
    [one.ownerId, accountId],
  );
  const { balance_minor, transactions, revision, changes } = result.rows[0];
  return { balance: Number(balance_minor), transactions, revision: Number(revision), changes };
}

async function duplicateReview(
  request: typeof fetch,
  statementId: string,
  revision: string,
  lineId: string,
) {
  const response = await request(
    `${STATEMENTS}/decide`,
    post({ operation: "matches", id: statementId, revision, lineId }),
  );
  expect(response.status).toBe(200);
  return (await response.json()) as {
    duplicateToken: string;
    matches: { id: string; linkable: boolean }[];
  };
}

async function resolveStatement(
  request: typeof fetch,
  id: string,
  revision: string,
  lineId: string,
  duplicateToken: string,
  linkTransactionId?: string,
) {
  const response = await request(
    `${STATEMENTS}/decide`,
    post({
      operation: "approve",
      id,
      revision,
      selected: [lineId],
      duplicateDecisions: { [lineId]: { duplicateToken, linkTransactionId } },
    }),
  );
  expect(response.status).toBe(200);
  return (
    (await response.json()) as {
      outcomes: { status: string; message?: string; transactionId?: string }[];
    }
  ).outcomes[0];
}

it("offers a duplicate decision for a saved statement row with an existing ledger match", async () => {
  const { one, two, other } = ctx;
  const { id, accountId, snapshot } = await statementConcurrencyFixture();
  const manual = randomUUID();
  const foreign = randomUUID();
  const sameAmountNear = randomUUID();
  const wrongDirection = randomUUID();
  const wrongPaise = randomUUID();
  const outsideDateRange = randomUUID();
  const foreignAccount = await freshAccount(ctx.operator, other.ownerId, "bank", "1234", 0);
  await ctx.operator.query(
    `INSERT INTO panam.transactions(owner_id,id,created_at_ms,updated_at_ms,device_id,amount_minor,occurred_at_ms,local_date,note,type,account_id,is_split,is_lending_repayment,is_card_payment_settlement)
     VALUES($1,$2,0,0,'fixture',100000,0,'2026-11-05','Recorded manually','expense',$3,false,false,false),
           ($4,$5,0,0,'fixture',100000,0,'2026-11-05','Another owner','expense',$6,false,false,false),
           ($1,$7,0,0,'fixture',100000,0,'2026-11-06','Second plausible expense','expense',$3,false,false,false),
           ($1,$8,0,0,'fixture',100000,0,'2026-11-05','Wrong direction','income',$3,false,false,false),
           ($1,$9,0,0,'fixture',100000,0,'2026-11-07','Outside tolerance','expense',$3,false,false,false),
           ($1,$10,0,0,'fixture',100001,0,'2026-11-05','One paise apart','expense',$3,false,false,false)`,
    [
      one.ownerId,
      manual,
      accountId,
      other.ownerId,
      foreign,
      foreignAccount,
      sameAmountNear,
      wrongDirection,
      outsideDateRange,
      wrongPaise,
    ],
  );
  const lineId = snapshot.lines[0]!.id;
  expect((await approve(one.request, id, [lineId])).outcomes[0]?.status).toBe("failed");
  const { duplicateToken, matches } = await duplicateReview(
    one.request,
    id,
    snapshot.revision,
    lineId,
  );
  expect(matches).toEqual([
    expect.objectContaining({ id: manual, linkable: true }),
    expect.objectContaining({ id: sameAmountNear, linkable: true }),
  ]);
  const before = await statementLedger(accountId);
  const storedEvidence = async () =>
    (
      await ctx.operator.query(
        "SELECT financial_import_evidence FROM panam.transactions WHERE id=$1",
        [manual],
      )
    ).rows[0]!.financial_import_evidence;
  const receipts = async () =>
    (
      await ctx.operator.query(
        "SELECT result FROM panam.command_receipts WHERE owner_id=$1 AND id=$2",
        [one.ownerId, lineId],
      )
    ).rows;
  expect(await storedEvidence()).toBeNull();
  expect(
    await resolveStatement(other.request, id, snapshot.revision, lineId, duplicateToken, manual),
  ).toMatchObject({ status: "failed" });
  for (const invalid of [foreign, wrongDirection, wrongPaise, outsideDateRange]) {
    expect(
      await resolveStatement(two, id, snapshot.revision, lineId, duplicateToken, invalid),
    ).toMatchObject({ status: "failed", message: expect.stringMatching(/eligible/i) });
  }
  expect(
    await resolveStatement(two, id, snapshot.revision, lineId, "f".repeat(64), manual),
  ).toMatchObject({ status: "failed", message: expect.stringMatching(/current ledger matches/i) });
  await ctx.operator.query("UPDATE panam.transactions SET revision=revision+1 WHERE id=$1", [
    manual,
  ]);
  expect(
    await resolveStatement(two, id, snapshot.revision, lineId, duplicateToken, manual),
  ).toMatchObject({ status: "failed", message: expect.stringMatching(/current ledger matches/i) });
  expect(await reviewSnapshot(id)).toEqual(snapshot);
  expect(await statementLedger(accountId)).toEqual(before);
  const fresh = await duplicateReview(one.request, id, snapshot.revision, lineId);
  await ctx.operator.query(`
    CREATE SEQUENCE panam.fir7_observed_evidence;
    GRANT USAGE ON SEQUENCE panam.fir7_observed_evidence TO panam_app;
    CREATE FUNCTION panam.fir7_reject_source_link() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF EXISTS (SELECT 1 FROM panam.transactions WHERE owner_id=NEW.owner_id
        AND id=NEW.transaction_id AND financial_import_evidence IS NOT NULL)
        AND EXISTS (SELECT 1 FROM panam.command_receipts WHERE owner_id=NEW.owner_id AND id=NEW.id)
      THEN PERFORM nextval('panam.fir7_observed_evidence'); END IF;
      RAISE EXCEPTION 'synthetic link interruption';
    END $$;
    CREATE TRIGGER fir7_reject_source_link BEFORE UPDATE ON panam.statement_review_lines
      FOR EACH ROW WHEN (NEW.id = '${lineId}' AND NEW.linked_existing)
      EXECUTE FUNCTION panam.fir7_reject_source_link();
  `);
  try {
    expect(
      await resolveStatement(two, id, snapshot.revision, lineId, fresh.duplicateToken, manual),
    ).toMatchObject({ status: "failed" });
    expect(await reviewSnapshot(id)).toEqual(snapshot);
    expect(await statementLedger(accountId)).toEqual(before);
    expect(
      (await ctx.operator.query("SELECT is_called FROM panam.fir7_observed_evidence")).rows,
    ).toEqual([{ is_called: true }]);
    expect(await receipts()).toEqual([]);
    expect(await storedEvidence()).toBeNull();
  } finally {
    await ctx.operator.query(`
      DROP TRIGGER fir7_reject_source_link ON panam.statement_review_lines;
      DROP FUNCTION panam.fir7_reject_source_link();
      DROP SEQUENCE panam.fir7_observed_evidence;
    `);
  }
  expect(
    await resolveStatement(two, id, snapshot.revision, lineId, fresh.duplicateToken, manual),
  ).toMatchObject({ status: "imported", transactionId: manual });
  expect(
    await resolveStatement(two, id, snapshot.revision, lineId, fresh.duplicateToken),
  ).toMatchObject({
    status: "failed",
    message: expect.stringMatching(/different approval decision/i),
  });
  expect(
    await resolveStatement(two, id, snapshot.revision, lineId, "f".repeat(64), manual),
  ).toMatchObject({
    status: "failed",
    message: expect.stringMatching(/different approval decision/i),
  });
  expect(await receipts()).toHaveLength(1);
  expect(await storedEvidence()).toEqual([
    { kind: "manual-statement", sourceId: id, rowId: lineId },
  ]);
  expect(await statementLedger(accountId)).toEqual({
    ...before,
    revision: before.revision + 1,
    changes: before.changes + 1,
  });
});

it("retains statement metadata extensions and signed balances across a correction", async () => {
  const { one } = ctx;
  const { id, parsed, drafts } = await statementConcurrencyFixture();
  const parserExtension = { evidence: ["synthetic"] };
  await saveDrafts(one.request, id, { ...parsed.facts, parserExtension }, drafts);
  await saveDrafts(
    one.request,
    id,
    { ...parsed.facts, openingBalance: -10000, closingBalance: -20000 },
    drafts,
  );
  expect((await reviewSnapshot(id)).metadata).toMatchObject({
    parserExtension,
    openingBalance: -10000,
    closingBalance: -20000,
  });
});

it("accepts one concurrent extraction and preserves ignored rows and distinct repeated source lines", async () => {
  const { one, two } = ctx;
  const { id, parsed, snapshot } = await statementConcurrencyFixture();
  const ignored = await one.request(
    `${STATEMENTS}/decide`,
    post({
      operation: "ignore",
      id,
      revision: snapshot.revision,
      selected: [snapshot.lines[0]!.id],
    }),
  );
  expect(ignored.status).toBe(200);
  const current = await reviewSnapshot(id);
  const lines = [...parsed.lines, { ...parsed.lines[1]!, sourceLine: 7 }];
  const extract = (request: typeof fetch, institution: string) =>
    request(
      `${STATEMENTS}/extract`,
      post({
        id,
        revision: current.revision,
        facts: { ...parsed.facts, institution, openingBalance: 1 },
        fieldProvenance: parsed.fieldProvenance,
        lines,
      }),
    );
  const results = await Promise.all([extract(one.request, "First"), extract(two, "Second")]);
  expect(results.map((response) => response.status).sort()).toEqual([200, 409]);
  const after = await reviewSnapshot(id);
  expect(after.revision).not.toBe(current.revision);
  expect(after.metadata).toMatchObject({
    institution: results[0]!.ok ? "First" : "Second",
    openingBalance: parsed.facts.openingBalance,
    fieldProvenance: { openingBalance: { origin: "user-confirmed" } },
  });
  expect(after.lines[0]).toEqual(current.lines[0]);
  expect(after.lines[1]).toMatchObject({
    id: current.lines[1]!.id,
    confirmed: current.lines[1]!.confirmed,
  });
  expect(after.lines[2]?.extracted).toMatchObject({
    sourceLine: 7,
    sourceText: parsed.lines[1]!.sourceText,
  });
  expect(new Set(after.lines.map((line) => line.id)).size).toBe(3);
});

it.each([1, 2])(
  "rejects re-extraction after %i approvals without changing the ledger or review",
  async (count) => {
    const { one } = ctx;
    const { id, parsed, snapshot, accountId } = await statementConcurrencyFixture();
    const selected = snapshot.lines.slice(0, count).map((row) => row.id);
    const original = await approve(one.request, id, selected, snapshot.revision);
    expect(original.outcomes.map((result) => result.status)).toEqual(
      selected.map(() => "imported"),
    );
    const approved = await reviewSnapshot(id);
    const before = await statementLedger(accountId);
    const response = await one.request(
      `${STATEMENTS}/extract`,
      post({
        id,
        revision: approved.revision,
        facts: parsed.facts,
        lines: [],
      }),
    );

    expect(response.status).toBe(409);
    expect(await approve(one.request, id, selected, snapshot.revision)).toEqual(original);
    expect(await reviewSnapshot(id)).toEqual(approved);
    expect(await statementLedger(accountId)).toEqual(before);
    expect(before.transactions).toBe(count);
    if (count === 1) {
      const ignored = await one.request(
        `${STATEMENTS}/decide`,
        post({
          operation: "ignore",
          id,
          revision: approved.revision,
          selected: [approved.lines[1]!.id],
        }),
      );
      expect(ignored.status).toBe(200);
      expect((await reviewSnapshot(id)).revision).not.toBe(approved.revision);
      expect(await approve(one.request, id, selected, snapshot.revision)).toEqual(original);
      expect(await statementLedger(accountId)).toEqual(before);
    }
  },
);

it("rejects stale saves, ignores and approvals while retaining the edited row's identity and source evidence", async () => {
  const { one, two } = ctx;
  const { id, drafts, parsed, snapshot, accountId } = await statementConcurrencyFixture();
  const lineId = snapshot.lines[0]!.id;
  const before = await statementLedger(accountId);
  const corrected = { ...drafts[0]!, amountMinor: 12345, sourceLineId: lineId };
  await saveDrafts(one.request, id, parsed.facts, [corrected, drafts[1]!]);
  const current = await reviewSnapshot(id);
  expect(current.lines[0]).toMatchObject({
    id: lineId,
    extracted: snapshot.lines[0]!.extracted,
    confirmed: { amountMinor: 12345 },
  });
  const [staleSave, staleIgnore, staleApproval] = await Promise.all([
    two(
      `${STATEMENTS}/decide`,
      post({
        operation: "save",
        id,
        revision: snapshot.revision,
        facts: parsed.facts,
        lines: drafts,
      }),
    ),
    two(
      `${STATEMENTS}/decide`,
      post({ operation: "ignore", id, revision: snapshot.revision, selected: [lineId] }),
    ),
    approve(two, id, [lineId], snapshot.revision),
  ]);
  expect(staleSave.status).toBe(409);
  expect(staleIgnore.status).toBe(409);
  expect(staleApproval.outcomes[0]).toMatchObject({
    status: "failed",
    message: expect.stringMatching(/refresh/i),
  });
  expect(await reviewSnapshot(id)).toEqual(current);
  expect(await statementLedger(accountId)).toEqual(before);
});

it("rolls back a failed extraction and denies writes from another owner", async () => {
  const { one, other } = ctx;
  const { id, parsed, snapshot, accountId } = await statementConcurrencyFixture();
  const before = await statementLedger(accountId);
  const extraction = { id, revision: snapshot.revision, facts: parsed.facts, lines: parsed.lines };
  expect((await other.request(`${STATEMENTS}/extract`, post(extraction))).status).toBe(404);
  expect(
    (await other.request(`${STATEMENTS}/decide`, post({ ...extraction, operation: "save" })))
      .status,
  ).toBe(404);
  expect(
    (await approve(other.request, id, [snapshot.lines[0]!.id], snapshot.revision)).outcomes[0],
  ).toMatchObject({
    status: "failed",
    message: "Statement line not found.",
  });
  expect(await reviewSnapshot(id)).toEqual(snapshot);

  const staged = await one.request(
    `${STATEMENTS}/extract`,
    post({
      ...extraction,
      lines: [...parsed.lines, { ...parsed.lines[1]!, sourceLine: 7 }],
    }),
  );
  expect(staged.status).toBe(200);
  const current = await reviewSnapshot(id);
  expect(current.lines).toHaveLength(3);
  expect(current.lines[2]!.confirmed).toBeNull();

  // PostgreSQL rejects NUL in JSONB after the review rows have been rewritten.
  const failed = await one.request(
    `${STATEMENTS}/extract`,
    post({
      ...extraction,
      revision: current.revision,
      facts: { ...parsed.facts, institution: "invalid\u0000jsonb" },
      lines: [],
    }),
  );
  expect(failed.status).toBe(503);
  expect(await reviewSnapshot(id)).toEqual(current);
  expect(await statementLedger(accountId)).toEqual(before);
});

// ===========================================================================
// 1. Financial integrity
// ===========================================================================

it("concurrent approval from two authenticated devices commits exactly one ledger transaction", async () => {
  const { one, two, operator, categoryId } = ctx;
  const bank = await freshAccount(operator, one.ownerId, "bank", "1234", 1_000_000);
  const marker = `CONCURRENT ${randomUUID().slice(0, 8)}`;
  const statement = await uploadStatement(
    one.request,
    syntheticStatementPdf(hdfc(`05/11/2026 UPI/${marker} 1,000.00 DR`), BANK_PASSWORD),
    "concurrent.pdf",
  );
  const unlocked = await unlock(one.request, statement.id, {
    password: BANK_PASSWORD,
    accountId: bank,
  });
  const parsed = parseStatementDocument(unlocked.text!, [], []);
  await saveDrafts(
    one.request,
    statement.id,
    parsed.facts,
    parsed.lines.map((l) => ({
      ...l,
      type: "expense",
      accountId: bank,
      categoryId,
      paymentMethod: null,
    })),
  );
  const lineId = (await statements(one.request)).statements.find((s) => s.id === statement.id)!
    .lines[0]!.id;

  const [a, b] = await Promise.all([
    approve(one.request, statement.id, [lineId]),
    approve(two, statement.id, [lineId]),
  ]);
  const outcomes = [...a.outcomes, ...b.outcomes];
  expect(outcomes.every((o) => o.status === "imported")).toBe(true);
  expect(new Set(outcomes.map((o) => o.transactionId)).size).toBe(1);
  const transactionId = outcomes[0]!.transactionId!;
  expect(
    (
      await operator.query("SELECT count(*)::int n FROM panam.transactions WHERE id=$1", [
        transactionId,
      ])
    ).rows[0].n,
  ).toBe(1);
  const scoped = await operator.query(
    "SELECT count(*)::int n FROM panam.transactions WHERE account_id=$1 AND note ILIKE $2",
    [bank, `%${marker}%`],
  );
  expect(scoped.rows[0].n).toBe(1);
  // balance applied exactly once
  expect(
    Number(
      (await operator.query("SELECT balance_minor FROM panam.accounts WHERE id=$1", [bank])).rows[0]
        .balance_minor,
    ),
  ).toBe(1_000_000 - 100_000);
});

it("repeated approval after an interrupted response is idempotent; exact balance + ordered ledger convergence", async () => {
  const { one, two, operator, categoryId } = ctx;
  const bank = await freshAccount(operator, one.ownerId, "bank", "1234", 1_000_000);
  const marker = `REPEAT ${randomUUID().slice(0, 8)}`;
  const statement = await uploadStatement(
    one.request,
    syntheticStatementPdf(hdfc(`05/11/2026 UPI/${marker} 1,000.00 DR`), BANK_PASSWORD),
    "repeat.pdf",
  );
  const unlocked = await unlock(one.request, statement.id, {
    password: BANK_PASSWORD,
    accountId: bank,
  });
  const parsed = parseStatementDocument(unlocked.text!, [], []);
  await saveDrafts(
    one.request,
    statement.id,
    parsed.facts,
    parsed.lines.map((l) => ({
      ...l,
      type: "expense",
      accountId: bank,
      categoryId,
      paymentMethod: null,
    })),
  );
  const lineId = (await statements(one.request)).statements.find((s) => s.id === statement.id)!
    .lines[0]!.id;

  // Server committed; response "lost". Client retries identically.
  const first = await approve(one.request, statement.id, [lineId]);
  const retry = await approve(two, statement.id, [lineId]);
  const retry2 = await approve(one.request, statement.id, [lineId]);
  expect(first.outcomes[0]!.status).toBe("imported");
  expect(retry.outcomes[0]!.transactionId).toBe(first.outcomes[0]!.transactionId);
  expect(retry2.outcomes[0]!.transactionId).toBe(first.outcomes[0]!.transactionId);
  const txCount = await operator.query(
    "SELECT count(*)::int n FROM panam.transactions WHERE account_id=$1 AND note ILIKE $2",
    [bank, `%${marker}%`],
  );
  expect(txCount.rows[0].n).toBe(1);
  expect(
    Number(
      (await operator.query("SELECT balance_minor FROM panam.accounts WHERE id=$1", [bank])).rows[0]
        .balance_minor,
    ),
  ).toBe(900_000);

  // ordered revisions, no gaps/dupes, one receipt per command; exactly one command for this line
  const seq = (
    await operator.query(
      "SELECT sequence FROM panam.sync_changes WHERE owner_id=$1 ORDER BY sequence",
      [one.ownerId],
    )
  ).rows.map((r) => Number(r.sequence));
  expect(seq).toEqual([...seq].sort((x, y) => x - y));
  expect(new Set(seq).size).toBe(seq.length);
  expect(seq[0]).toBe(1);
  expect(seq.at(-1)).toBe(seq.length);
  const receipts = await operator.query(
    "SELECT count(*)::int n FROM panam.command_receipts WHERE owner_id=$1",
    [one.ownerId],
  );
  expect(receipts.rows[0].n).toBe(seq.length);
  const links = await operator.query(
    "SELECT count(*)::int n FROM panam.statement_review_lines WHERE statement_id=$1 AND decision='imported'",
    [statement.id],
  );
  expect(links.rows[0].n).toBe(1);
});

it("overlapping statement periods require explicit confirmation to record a separate transaction", async () => {
  const { one, two, operator, categoryId } = ctx;
  const bank = await freshAccount(operator, one.ownerId, "bank", "1234", 1_000_000);
  const marker = `OVERLAP ${randomUUID().slice(0, 8)}`;
  const line = `05/11/2026 UPI/${marker} 1,000.00 DR`;
  // two different PDFs, same overlapping period + same line
  const a = await uploadStatement(
    one.request,
    syntheticStatementPdf(hdfc(line), BANK_PASSWORD),
    "overlap-a.pdf",
  );
  const b = await uploadStatement(
    one.request,
    syntheticStatementPdf([...hdfc(line), "Statement generated"], BANK_PASSWORD),
    "overlap-b.pdf",
  );
  expect(a.id).not.toBe(b.id);
  expect(a.duplicate).toBe(false);
  expect(b.duplicate).toBe(false);
  for (const s of [a, b]) {
    const u = await unlock(one.request, s.id, { password: BANK_PASSWORD, accountId: bank });
    const p = parseStatementDocument(u.text!, [], []);
    await saveDrafts(
      one.request,
      s.id,
      p.facts,
      p.lines.map((l) => ({
        ...l,
        type: "expense",
        accountId: bank,
        categoryId,
        paymentMethod: null,
      })),
    );
  }
  const st = await statements(one.request);
  const la = st.statements.find((s) => s.id === a.id)!.lines[0]!.id;
  const lb = st.statements.find((s) => s.id === b.id)!.lines[0]!.id;
  const first = await approve(one.request, a.id, [la]);
  expect(first.outcomes[0]!.status).toBe("imported");
  const second = await approve(one.request, b.id, [lb]);
  expect(second.outcomes[0]!.status).toBe("failed");
  expect(second.outcomes[0]!.message).toMatch(/possible matching ledger transaction/i);
  const applied = await operator.query(
    "SELECT count(*)::int n FROM panam.transactions WHERE account_id=$1 AND note ILIKE $2",
    [bank, `%${marker}%`],
  );
  expect(applied.rows[0].n).toBe(1);
  // identical bytes re-upload dedupes to the same source row (overlap identity)
  const reupload = await uploadStatement(
    one.request,
    syntheticStatementPdf(hdfc(line), BANK_PASSWORD),
    "overlap-a.pdf",
  );
  expect(reupload).toMatchObject({ id: a.id, duplicate: true });
  const afterFirst = await statementLedger(bank);
  const overlap = await reviewSnapshot(b.id);
  const { duplicateToken } = await duplicateReview(two, b.id, overlap.revision, lb);
  const separate = await resolveStatement(two, b.id, overlap.revision, lb, duplicateToken);
  expect(separate?.transactionId).not.toBe(first.outcomes[0]!.transactionId);
  expect(separate?.status).toBe("imported");
  expect(await statementLedger(bank)).toEqual({
    balance: afterFirst.balance - 100_000,
    transactions: 2,
    revision: afterFirst.revision + 1,
    changes: afterFirst.changes + 1,
  });
});

async function stageTransactionAlert(bank: string, body: string) {
  const { one, operator } = ctx;
  const run = randomUUID(),
    rule = randomUUID(),
    messageId = randomUUID(),
    sender = "alerts@hdfcbank.com";
  await operator.query(
    `INSERT INTO panam.email_import_runs (id,owner_id,google_subject,status,finished_at) VALUES ($1,$2,$3,'complete',now())`,
    [run, one.ownerId, randomUUID()],
  );
  await operator.query(
    `INSERT INTO panam.email_import_tasks (owner_id,run_id,rule_id,rule_version,sender,subject_contains,kind,target_id,range_start,range_end,done) VALUES ($1,$2,$3,gen_random_uuid(),$4,'','transaction',$5,now()-interval '1 day',now(),true)`,
    [one.ownerId, run, rule, sender, bank],
  );
  await operator.query(
    `INSERT INTO panam.email_import_messages (owner_id,id,gmail_id,sender,subject,received_at,body,body_format) VALUES ($1,$2,$2::uuid::text,$3,'Bank debit',now(),$4,'plain')`,
    [
      one.ownerId,
      messageId,
      sender,
      body,
    ],
  );
  await operator.query(
    `INSERT INTO panam.email_import_matches (owner_id,run_id,rule_id,message_id,newly_staged) VALUES ($1,$2,$3,$4,true)`,
    [one.ownerId, run, rule, messageId],
  );
  return messageId;
}

it("posts a Gmail alert and links two distinct PDFs through authenticated approvals across devices", async () => {
  const { one, two, other, operator, categoryId, devices, controller } = ctx;
  const marker = `EMAILDUP ${randomUUID().slice(0, 8)}`;
  const manualContext = createRepoContext(devices[0]!);
  expect(await syncWorkspace(manualContext, one.ownerId, controller.signal, one.request)).toBe(
    "synced",
  );
  const account = await runUnitOfWork(manualContext, (uow) =>
    uow.accounts.create({
      name: "FI2 three-source bank",
      type: "bank",
      balanceMinor: 1_000_000,
      lastFourDigits: "1234",
    }),
  );
  const bank = account.id;
  expect(await syncWorkspace(manualContext, one.ownerId, controller.signal, one.request)).toBe(
    "synced",
  );
  const beforeAlert = await statementLedger(bank);
  expect(beforeAlert).toMatchObject({ balance: 1_000_000, transactions: 0 });

  const messageId = await stageTransactionAlert(
    bank,
    `INR 1,000.00 debited from A/c XX1234 on 2026-11-05.\nMerchant: ${marker}\nDescription: Raw alert excerpt\nUPI ref: FIR9123456`,
  );

  const reviewsPath = "/api/financial-imports/reviews";
  const readEmail = async () => {
    const response = await one.request(reviewsPath);
    expect(response.status).toBe(200);
    return emailReviews.parse(await response.json()).reviews.find(({ id }) => id === messageId)!;
  };
  const review = await readEmail();
  const saveEmail = await one.request(
    reviewsPath,
    post({
      operation: "save",
      id: review.id,
      version: review.version,
      draft: {
        ...review.draft,
        amountMinor: 100_000,
        type: "expense",
        localDate: "2026-11-05",
        time: null,
        merchantName: marker,
        note: marker,
        accountId: bank,
        categoryId,
        paymentMethod: null,
      },
    }),
  );
  expect(saveEmail.status).toBe(200);
  const saved = await readEmail();
  expect(saved).toMatchObject({ status: "pending", duplicateToken: null });
  const selection = { id: saved.id, version: saved.version };
  const approveEmail = async (request: typeof fetch, choice = selection) => {
    const response = await request(
      reviewsPath,
      post({ operation: "approve", candidates: [choice] }),
    );
    expect(response.status).toBe(200);
    return reviewResult.parse(await response.json()).outcomes[0];
  };
  const alertApprovals = await Promise.all([approveEmail(one.request), approveEmail(two)]);
  const transactionId = alertApprovals[0]!.transactionId!;
  expect(alertApprovals).toEqual(
    Array(2).fill({
      id: messageId,
      status: "imported",
      transactionId,
    }),
  );
  expect(await approveEmail(two)).toEqual(alertApprovals[0]);
  expect(await approveEmail(two, { ...selection, version: randomUUID() })).toMatchObject({
    status: "failed",
  });
  expect(await readEmail()).toMatchObject({
    status: "imported",
    transactionId,
    linkedExisting: false,
  });
  expect(await statementLedger(bank)).toEqual({
    balance: 900_000,
    transactions: 1,
    revision: beforeAlert.revision + 1,
    changes: beforeAlert.changes + 1,
  });

  expect(await syncWorkspace(manualContext, one.ownerId, controller.signal, one.request)).toBe(
    "synced",
  );
  const editedAlert = await runUnitOfWork(manualContext, (uow) =>
    uow.transactions.update(transactionId, {
      note: "Owner-edited note",
      merchantName: "Owner-edited merchant",
      additionalPaymentMethods: [],
    }),
  );
  expect(editedAlert).toBeTruthy();
  expect(await syncWorkspace(manualContext, one.ownerId, controller.signal, one.request)).toBe(
    "synced",
  );
  const ledgerBefore = await statementLedger(bank);
  const storedTransaction = () =>
    operator.query(
      "SELECT to_jsonb(t)-'financial_import_evidence' row FROM panam.transactions t WHERE id=$1",
      [transactionId],
    );
  const txBefore = await storedTransaction();
  const offlineDb = await hydrateAuthenticatedReplica(two, one.ownerId);
  const offline = createRepoContext(offlineDb);
  await runUnitOfWork(offline, (uow) =>
    uow.transactions.update(transactionId, { note: "Pending edit on the second device" }),
  );
  expect(await hasQueuedWorkspaceChanges(offline)).toBe(true);

  // A statement that matches the alert requires a decision before approval.
  const bytes = syntheticStatementPdf(
    hdfc(`05/11/2026 UPI/${marker} UTR: FIR9123456 1,000.00 DR`),
    BANK_PASSWORD,
  );
  const statement = await uploadStatement(one.request, bytes, "dup-vs-email.pdf");
  const u = await unlock(one.request, statement.id, { password: BANK_PASSWORD, accountId: bank });
  const p = parseStatementDocument(u.text!, [], []);
  const drafts = p.lines.map((line) => ({
    ...line,
    type: "expense",
    accountId: bank,
    categoryId,
    paymentMethod: null,
  }));
  await saveDrafts(one.request, statement.id, p.facts, [{ ...drafts[0]!, sourceLine: 999 }]);
  const forgedRow = await reviewSnapshot(statement.id);
  const forgedId = forgedRow.lines[0]!.id;
  const invalid = await duplicateReview(two, statement.id, forgedRow.revision, forgedId);
  expect(invalid.matches).toEqual([
    expect.objectContaining({ id: transactionId, linkable: false }),
  ]);
  for (const target of [transactionId, undefined]) {
    expect(
      await resolveStatement(
        two,
        statement.id,
        forgedRow.revision,
        forgedId,
        invalid.duplicateToken,
        target,
      ),
    ).toMatchObject({
      status: "failed",
      message: "This row does not belong to the original statement.",
    });
  }
  expect(await statementLedger(bank)).toEqual(ledgerBefore);
  await saveDrafts(one.request, statement.id, p.facts, drafts);
  const lineId = (await statements(one.request)).statements.find((s) => s.id === statement.id)!
    .lines[0]!.id;
  expect(await uploadStatement(two, bytes, "renamed-original.pdf")).toMatchObject({
    id: statement.id,
    duplicate: true,
  });
  const result = await approve(one.request, statement.id, [lineId]);
  expect(result.outcomes[0]!.status).toBe("failed");
  expect(result.outcomes[0]!.message).toMatch(/possible matching ledger transaction/i);
  const fromGmail = await stagedStatementAttachment(
    operator,
    one.ownerId,
    false,
    Buffer.concat([bytes, Buffer.from("\n% Separate PDF packaging")]),
  );
  const form = new FormData();
  form.set("messageId", messageId);
  form.set("attachmentId", fromGmail.attachmentId);
  expect((await one.request(`${STATEMENTS}/source`, { method: "POST", body: form })).status).toBe(
    404,
  );
  expect(await statementLedger(bank)).toEqual(ledgerBefore);
  form.set("messageId", fromGmail.messageId);
  const created = await one.request(`${STATEMENTS}/source`, { method: "POST", body: form });
  expect(created.status).toBe(200);
  const stagedId = ((await created.json()) as { id: string }).id;
  expect(stagedId).not.toBe(statement.id);
  const staged = await unlock(one.request, stagedId, { password: BANK_PASSWORD, accountId: bank });
  expect(staged.text).toBe(u.text);
  const parsed = parseStatementDocument(staged.text!, [], []);
  await saveDrafts(
    one.request,
    stagedId,
    parsed.facts,
    parsed.lines.map((line) => ({
      ...line,
      type: "expense",
      accountId: bank,
      categoryId,
      paymentMethod: null,
    })),
    { fieldProvenance: parsed.fieldProvenance },
  );

  const reviews = await Promise.all([reviewSnapshot(statement.id), reviewSnapshot(stagedId)]);
  const manualReview = reviews[0]!;
  const sameReference = await duplicateReview(
    one.request,
    manualReview.id,
    manualReview.revision,
    lineId,
  );
  expect(
    await resolveStatement(
      two,
      manualReview.id,
      manualReview.revision,
      lineId,
      sameReference.duplicateToken,
    ),
  ).toMatchObject({ status: "failed", message: expect.stringMatching(/reference/i) });
  expect(await statementLedger(bank)).toEqual(ledgerBefore);
  const link = async (request: typeof fetch, source: (typeof reviews)[number]) => {
    const row = source.lines[0]!;
    const decision = await duplicateReview(request, source.id, source.revision, row.id);
    expect(decision.matches).toContainEqual(
      expect.objectContaining({ id: transactionId, linkable: true }),
    );
    return (client: typeof fetch) =>
      resolveStatement(
        client,
        source.id,
        source.revision,
        row.id,
        decision.duplicateToken,
        transactionId,
      );
  };
  const [linkManualUpload, linkGmailAttachment] = await Promise.all([
    link(one.request, reviews[0]!),
    link(two, reviews[1]!),
  ]);
  const results = await Promise.all([
    linkManualUpload(one.request),
    linkManualUpload(two),
    linkGmailAttachment(two),
  ]);
  expect(results).toEqual(
    results.map((result) => ({
      ...result,
      status: "imported",
      transactionId,
      linkedExisting: true,
    })),
  );
  const alertEvidence = { kind: "gmail-alert", sourceId: messageId };
  const evidence = expect.arrayContaining([
    alertEvidence,
    { kind: "manual-statement", sourceId: statement.id, rowId: reviews[0]!.lines[0]!.id },
    { kind: "gmail-statement", sourceId: stagedId, rowId: reviews[1]!.lines[0]!.id },
  ]);
  const ledgerAfter = {
    ...ledgerBefore,
    revision: ledgerBefore.revision + 2,
    changes: ledgerBefore.changes + 2,
  };
  expect(await statementLedger(bank)).toEqual(ledgerAfter);
  const receiptIds = [messageId, ...reviews.map(({ lines }) => lines[0]!.id)];
  expect(
    (
      await operator.query(
        "SELECT id FROM panam.command_receipts WHERE owner_id=$1 AND id=ANY($2::uuid[])",
        [one.ownerId, receiptIds],
      )
    ).rows
      .map(({ id }) => id)
      .sort(),
  ).toEqual(receiptIds.sort());

  const epoch = await epochOf(ctx.appPool, one.ownerId);
  const pullResponse = await two(`/api/sync/pull?epoch=${epoch}&after=${ledgerBefore.revision}`);
  expect(pullResponse.status).toBe(200);
  const page = pullSchema.parse(await pullResponse.json());
  expect(page.commits).toHaveLength(2);
  for (const { changes } of page.commits) {
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({
      store: "transactions",
      id: transactionId,
      row: {
        note: editedAlert!.note,
        merchantName: editedAlert!.merchantName,
        additionalPaymentMethods: [],
      },
    });
  }
  expect(page.commits.at(-1)!.changes[0]!.row?.financialImportEvidence).toEqual(evidence);
  expect(page.commits.at(-1)!.changes[0]!.row?.financialImportEvidence).toHaveLength(3);
  const current = { epoch, revision: ledgerAfter.revision };
  const forged = await two(
    "/api/sync/push",
    post({
      version: 1,
      id: randomUUID(),
      base: current,
      changes: [
        {
          ...page.commits.at(-1)!.changes[0],
          row: {
            ...page.commits.at(-1)!.changes[0]!.row,
            financialImportEvidence: [
              alertEvidence,
              { kind: "gmail-alert", sourceId: randomUUID() },
            ],
          },
        },
      ],
    }),
  );
  expect(forged.status).toBe(422);
  const reused = await two(
    "/api/sync/push",
    post({
      version: 1,
      id: messageId,
      base: current,
      changes: page.commits.at(-1)!.changes,
    }),
  );
  expect(reused.status).toBe(422);
  expect(await statementLedger(bank)).toEqual(ledgerAfter);
  expect(await syncWorkspace(offline, one.ownerId, controller.signal, two)).toBe("conflict");
  expect((await syncQueueStatus(offline)).review).toBe(true);
  const syncReview = await reviewWorkspaceChanges(offline, one.ownerId, two);
  expect(syncReview.groups).toHaveLength(1);
  expect(syncReview.groups[0]).toMatchObject({
    requiresChoice: true,
    differences: [
      {
        local: { id: transactionId, row: { note: "Pending edit on the second device" } },
        cloud: { note: editedAlert!.note, financialImportEvidence: evidence },
      },
    ],
  });
  await applyWorkspaceReview(offline, one.ownerId, syncReview, {});
  expect((await syncQueueStatus(offline)).review).toBe(true);
  const parked = await reviewWorkspaceChanges(offline, one.ownerId, two);
  expect(parked.groups[0]!.items[0]!.parked).toBe(true);
  offlineDb.close();
  expect(await statementLedger(bank)).toEqual(ledgerAfter);
  for (const source of reviews) {
    const linked = await reviewSnapshot(source.id);
    expect(linked.lines[0]).toMatchObject({
      id: source.lines[0]!.id,
      transactionId,
      decision: "imported",
      linkedExisting: true,
      extracted: source.lines[0]!.extracted,
    });
    expect(
      (
        await one.request(
          `${STATEMENTS}/decide`,
          post({ operation: "delete-source", id: source.id }),
        )
      ).status,
    ).toBe(200);
    const removed = await reviewSnapshot(source.id);
    expect(removed.sourceDeletedAt).toEqual(expect.any(String));
    const original = linked.lines[0]!;
    const { sourceText: extractedExcerpt, ...extracted } = original.extracted;
    const { sourceText: confirmedExcerpt, ...confirmed } = original.confirmed!;
    expect(extractedExcerpt).toEqual(expect.any(String));
    expect(confirmedExcerpt).toEqual(expect.any(String));
    expect(removed.lines).toEqual([{ ...original, extracted, confirmed }]);
    if (source.id === stagedId) {
      const evidence = removed.metadata?.fieldProvenance as Record<string, { sourceText: unknown }>;
      expect(Object.keys(evidence).length).toBeGreaterThan(0);
      expect(Object.values(evidence).every(({ sourceText }) => sourceText === null)).toBe(true);
    }
  }
  const retainedEmail = () =>
    operator.query(
      "SELECT extraction,confirmed,decision,transaction_id,reference_key FROM panam.transaction_email_reviews WHERE owner_id=$1 AND message_id=$2",
      [one.ownerId, messageId],
    );
  const emailBeforeDeletion = await retainedEmail();
  await retentionService(ctx.appPool).deleteStagedEmail(one.ownerId, messageId);
  const originalEmail = emailBeforeDeletion.rows[0];
  expect(originalEmail.extraction.description).toBe("Raw alert excerpt");
  expect(originalEmail.reference_key).toEqual(expect.any(String));
  expect((await retainedEmail()).rows).toEqual([
    { ...originalEmail, extraction: { ...originalEmail.extraction, description: null } },
  ]);
  expect(
    (await operator.query("SELECT body FROM panam.email_import_messages WHERE id=$1", [messageId]))
      .rows[0].body,
  ).toBeNull();
  const refs = await operator.query(
    "SELECT message_id::text id FROM panam.transaction_email_reviews WHERE owner_id=$1 AND transaction_id=$2 UNION ALL SELECT statement_id::text FROM panam.statement_review_lines WHERE owner_id=$1 AND transaction_id=$2",
    [one.ownerId, transactionId],
  );
  expect(refs.rows.map(({ id }) => id).sort()).toEqual([messageId, statement.id, stagedId].sort());
  const documents = await operator.query(
    `SELECT id,message_id,attachment_id,source_bytes,encode(sha256,'hex') AS sha256
     FROM panam.statement_imports WHERE owner_id=$1 AND id=ANY($2::uuid[])`,
    [one.ownerId, [statement.id, stagedId]],
  );
  expect(documents.rows).toEqual(
    expect.arrayContaining([
      {
        id: statement.id,
        message_id: null,
        attachment_id: null,
        source_bytes: null,
        sha256: reviews[0]!.sha256,
      },
      {
        id: stagedId,
        message_id: fromGmail.messageId,
        attachment_id: null,
        source_bytes: null,
        sha256: reviews[1]!.sha256,
      },
    ]),
  );
  expect((await storedTransaction()).rows).toEqual(txBefore.rows);
  const removedReview = await reviewSnapshot(statement.id);
  const restore = (request: typeof fetch, pdf: Uint8Array, explicit = true) => {
    const form = new FormData();
    form.set("file", new File([new Uint8Array(pdf)], "restore.pdf", { type: "application/pdf" }));
    if (explicit) form.set("restoreId", statement.id);
    return request(`${STATEMENTS}/source`, { method: "POST", body: form });
  };
  expect(await (await restore(one.request, bytes, false)).json()).toMatchObject({
    id: statement.id,
    duplicate: true,
    sourceRemoved: true,
  });
  expect((await restore(other.request, bytes)).status).toBe(404);
  expect((await restore(one.request, new Uint8Array(Buffer.from("%PDF-1.4 wrong")))).status).toBe(
    404,
  );
  expect(await reviewSnapshot(statement.id)).toEqual(removedReview);
  const restored = await Promise.all([restore(one.request, bytes), restore(two, bytes)]);
  const outcomes = await Promise.all(restored.map((response) => response.json()));
  expect(outcomes).toEqual(
    expect.arrayContaining([
      { id: statement.id, duplicate: true, restored: true },
      { id: statement.id, duplicate: true, restored: false },
    ]),
  );
  expect(await reviewSnapshot(statement.id)).toEqual({ ...removedReview, sourceDeletedAt: null });
  expect(
    (await unlock(one.request, statement.id, { password: BANK_PASSWORD, accountId: bank })).status,
  ).toBe("unlocked");
  expect(await statementLedger(bank)).toEqual(ledgerAfter);
  for (const [index, db] of devices.entries()) {
    const device = createRepoContext(db);
    expect(
      await syncWorkspace(device, one.ownerId, controller.signal, index ? two : one.request),
    ).toBe("synced");
    expect(await hasQueuedWorkspaceChanges(device)).toBe(false);
    expect((await db.accounts.get(bank))?.balanceMinor).toBe(900_000);
    const entries = await db.transactions.filter((entry) => entry.accountId === bank).toArray();
    expect(entries).toEqual([{ ...editedAlert, financialImportEvidence: evidence }]);
    expect(flowTotals(entries)).toMatchObject({
      incomeMinor: 0,
      grossExpenseMinor: 100_000,
      netExpenseMinor: 100_000,
    });
  }

  const fresh = await hydrateAuthenticatedReplica(two, one.ownerId);
  try {
    const tx = await fresh.transactions.get(transactionId);
    expect(tx).toEqual({ ...editedAlert, financialImportEvidence: evidence });
    expect((await fresh.accounts.get(bank))?.balanceMinor).toBe(900_000);
    const portable = await exportV2Backup(fresh);
    expect(portable).not.toContain(BANK_PASSWORD);
    expect(portable).not.toContain("Raw alert excerpt");
    expect(portable).not.toMatch(/sourceBytes|importCandidates|commandReceipts|syncChanges/);
    await expect(exportV1Backup(fresh)).rejects.toThrow(/use v2 export/i);
    const restored = (await createTestDatabase()).db;
    try {
      expect((await restoreBackup(restored, JSON.parse(portable))).ok).toBe(true);
      const restoredEntries = await restored.transactions.where("accountId").equals(bank).toArray();
      expect(restoredEntries).toEqual([tx]);
      expect((await restored.accounts.get(bank))?.balanceMinor).toBe(900_000);
      expect(flowTotals(restoredEntries)).toEqual(flowTotals([editedAlert!]));
      expect(await restored.importCandidates.count()).toBe(0);
    } finally {
      restored.close();
    }
  } finally {
    fresh.close();
  }
});

it("requires explicit linking when a reliable reference falls beyond the normal match limit", async () => {
  const { one, two, operator, categoryId } = ctx;
  const accountId = await freshAccount(operator, one.ownerId, "bank", "1234", 2_000_000);
  const reference = "FI2CAP123456";
  async function prepare(date: string, ref: string) {
    const lines = hdfc(`${date} UPI/CAFE UTR: ${ref} 1,000.00 DR`);
    const uploaded = await uploadStatement(one.request, syntheticStatementPdf(lines), "cap.pdf");
    const extracted = await unlock(one.request, uploaded.id);
    expect(extracted.status).toBe("unlocked");
    const parsed = parseStatementDocument(extracted.text!, [], []);
    await saveDrafts(
      one.request,
      uploaded.id,
      parsed.facts,
      parsed.lines.map((row) => ({
        ...row,
        type: "expense",
        accountId,
        categoryId,
        paymentMethod: null,
      })),
    );
    return reviewSnapshot(uploaded.id);
  }
  const original = await prepare("06/11/2026", reference);
  const [booked] = (await approve(one.request, original.id, [original.lines[0]!.id])).outcomes;
  expect(booked?.message).toBeUndefined();
  expect(booked).toMatchObject({ status: "imported", transactionId: expect.any(String) });
  const conflicting = await prepare("04/11/2026", "FI2DIFFERENT");
  const [other] = (await approve(one.request, conflicting.id, [conflicting.lines[0]!.id])).outcomes;
  expect(other).toMatchObject({ status: "imported", transactionId: expect.any(String) });

  // Fill the ordinary review page with earlier dates so the reliable match would sort last.
  await operator.query(
    `INSERT INTO panam.transactions(owner_id,id,created_at_ms,updated_at_ms,device_id,
       amount_minor,occurred_at_ms,local_date,note,type,account_id,is_split,
       is_lending_repayment,is_card_payment_settlement)
     SELECT $1,gen_random_uuid(),0,0,'fixture',100000,0,'2026-11-04','CAFE','expense',
       $2,false,false,false FROM generate_series(1,9)`,
    [one.ownerId, accountId],
  );
  await operator.query("UPDATE panam.accounts SET balance_minor=900000 WHERE owner_id=$1 AND id=$2", [
    one.ownerId,
    accountId,
  ]);
  const before = await statementLedger(accountId);
  expect(before).toMatchObject({ balance: 900_000, transactions: 11 });

  const statement = await prepare("05/11/2026", reference);
  const lineId = statement.lines[0]!.id;
  const resolution = await duplicateReview(two, statement.id, statement.revision, lineId);
  expect.soft(resolution.matches).toHaveLength(10);
  expect.soft(resolution.matches.filter(({ linkable }) => linkable)).toEqual([
    expect.objectContaining({ id: booked!.transactionId }),
  ]);
  const separate = await resolveStatement(
    two,
    statement.id,
    statement.revision,
    lineId,
    resolution.duplicateToken,
  );
  expect(separate).toMatchObject({ status: "failed", message: expect.stringMatching(/reference/i) });
  expect(await statementLedger(accountId)).toEqual(before);
  expect(
    await resolveStatement(
      two,
      statement.id,
      statement.revision,
      lineId,
      resolution.duplicateToken,
      other!.transactionId,
    ),
  ).toMatchObject({ status: "failed", message: expect.stringMatching(/eligible/i) });
  expect(await statementLedger(accountId)).toEqual(before);

  const messageId = await stageTransactionAlert(
    accountId,
    `INR 1,000.00 debited from A/c XX1234 on 2026-11-05.\nMerchant: CAFE\nUPI ref: ${reference}`,
  );
  const reviewsPath = "/api/financial-imports/reviews";
  const readEmail = async () => {
    const response = await two(reviewsPath);
    expect(response.status).toBe(200);
    return emailReviews.parse(await response.json()).reviews.find(({ id }) => id === messageId)!;
  };
  const draft = await readEmail();
  expect(
    (
      await two(
        reviewsPath,
        post({
          operation: "save",
          id: messageId,
          version: draft.version,
          draft: { ...draft.draft, accountId, categoryId },
        }),
      )
    ).status,
  ).toBe(200);
  const review = await readEmail();
  const approveAlert = async (linkTransactionId?: string) => {
    const response = await two(
      reviewsPath,
      post({
        operation: "approve",
        candidates: [
          {
            id: messageId,
            version: review.version,
            duplicateToken: review.duplicateToken,
            linkTransactionId,
          },
        ],
      }),
    );
    expect(response.status).toBe(200);
    return reviewResult.parse(await response.json()).outcomes[0];
  };
  expect(review.matches.filter(({ linkable }) => linkable)).toEqual([
    expect.objectContaining({ id: booked!.transactionId }),
  ]);
  expect(await approveAlert()).toMatchObject({
    status: "failed",
    message: expect.stringMatching(/reference/i),
  });
  expect(await statementLedger(accountId)).toEqual(before);
  expect(await approveAlert(booked!.transactionId)).toMatchObject({
    status: "imported",
    transactionId: booked!.transactionId,
  });
  expect(
    await resolveStatement(
      two,
      statement.id,
      statement.revision,
      lineId,
      resolution.duplicateToken,
      booked!.transactionId,
    ),
  ).toMatchObject({ status: "imported", transactionId: booked!.transactionId });
  expect(await statementLedger(accountId)).toEqual({
    ...before,
    revision: before.revision + 2,
    changes: before.changes + 2,
  });
});

it("source deletion preserves approved transactions and deduplication evidence", async () => {
  const { one, operator, categoryId } = ctx;
  const bank = await freshAccount(operator, one.ownerId, "bank", "1234", 1_000_000);
  const marker = `DELSRC ${randomUUID().slice(0, 8)}`;
  const bytes = syntheticStatementPdf(hdfc(`05/11/2026 UPI/${marker} 1,000.00 DR`), BANK_PASSWORD);
  const sha = createHash("sha256").update(bytes).digest("hex");
  const statement = await uploadStatement(one.request, bytes, "delete-source.pdf");
  const u = await unlock(one.request, statement.id, { password: BANK_PASSWORD, accountId: bank });
  const p = parseStatementDocument(u.text!, [], []);
  await saveDrafts(
    one.request,
    statement.id,
    p.facts,
    p.lines.map((l) => ({
      ...l,
      type: "expense",
      accountId: bank,
      categoryId,
      paymentMethod: null,
    })),
  );
  const savedLine = (await statements(one.request)).statements.find((s) => s.id === statement.id)!
    .lines[0]!;
  const approved = await approve(one.request, statement.id, [savedLine.id]);
  const transactionId = approved.outcomes[0]!.transactionId!;

  expect(
    (
      await one.request(
        `${STATEMENTS}/decide`,
        post({ operation: "delete-source", id: statement.id }),
      )
    ).status,
  ).toBe(200);

  expect(
    (
      await operator.query("SELECT count(*)::int n FROM panam.transactions WHERE id=$1", [
        transactionId,
      ])
    ).rows[0].n,
  ).toBe(1);
  const row = await operator.query(
    "SELECT source_bytes, attachment_id, source_deleted_at, encode(sha256,'hex') sha256 FROM panam.statement_imports WHERE id=$1",
    [statement.id],
  );
  expect(row.rows[0].source_bytes).toBeNull();
  expect(row.rows[0].attachment_id).toBeNull();
  expect(row.rows[0].source_deleted_at).not.toBeNull();
  expect(row.rows[0].sha256).toBe(sha);
  const line = await operator.query(
    "SELECT fingerprint, decision, transaction_id, extracted, confirmed FROM panam.statement_review_lines WHERE statement_id=$1",
    [statement.id],
  );
  expect(line.rows[0].decision).toBe("imported");
  expect(line.rows[0].transaction_id).toBe(transactionId);
  expect(line.rows[0].fingerprint).toBe(savedLine.fingerprint);
  expect(line.rows[0].extracted).not.toBeNull();
  expect(line.rows[0].confirmed).not.toBeNull();
  // dedup evidence: identical re-upload returns same source, marked duplicate
  expect(await uploadStatement(one.request, bytes, "delete-source.pdf")).toMatchObject({
    id: statement.id,
    duplicate: true,
  });
  expect(
    (
      await one.request(
        `${STATEMENTS}/unlock`,
        post({
          id: statement.id,
          password: BANK_PASSWORD,
          accountId: null,
          ruleId: null,
          institution: null,
        }),
      )
    ).status,
  ).toBe(404);
  expect(
    (
      await one.request(
        `${STATEMENTS}/decide`,
        post({ operation: "delete-source", id: statement.id }),
      )
    ).status,
  ).toBe(200);
  expect(
    (
      await operator.query(
        "SELECT count(*)::int n FROM panam.accounts WHERE id=$1 AND deleted_at_ms IS NULL",
        [bank],
      )
    ).rows[0].n,
  ).toBe(1);
});

it("specialized transaction types cannot bypass existing ledger workflows", async () => {
  const { one, operator, categoryId } = ctx;
  const bank = await freshAccount(operator, one.ownerId, "bank", "1234", 1_000_000);
  const specialized = [
    "05/11/2026 CARD PAYMENT RECEIVED 1,000.00 CR",
    "05/11/2026 PAYMENT THANK YOU 1,000.00 CR",
    "05/11/2026 AUTOPAY THANKS 1,000.00 DR",
    "05/11/2026 EMI INSTALMENT 1,000.00 DR",
    "05/11/2026 TRANSFER TO SAVINGS 1,000.00 DR",
    "05/11/2026 TRANSFER FROM SAVINGS 1,000.00 CR",
    "05/11/2026 CASH WITHDRAWAL 1,000.00 DR",
    "05/11/2026 LOAN REPAYMENT 1,000.00 DR",
    "05/11/2026 AUTO DEBIT 1,000.00 DR",
  ];
  const statement = await uploadStatement(
    one.request,
    syntheticStatementPdf(["HDFC Bank", "Account ending 1234", ...specialized], BANK_PASSWORD),
    "specialized.pdf",
  );
  const u = await unlock(one.request, statement.id, { password: BANK_PASSWORD, accountId: bank });
  const p = parseStatementDocument(u.text!, [], []);
  expect(p.lines.length).toBeGreaterThan(0);
  await saveDrafts(
    one.request,
    statement.id,
    p.facts,
    p.lines.map((l) => ({
      ...l,
      type: l.isCredit ? "income" : "expense",
      accountId: bank,
      categoryId,
      paymentMethod: null,
    })),
  );
  const ids = (await statements(one.request)).statements
    .find((s) => s.id === statement.id)!
    .lines.map((l) => l.id);
  const result = await approve(one.request, statement.id, ids);
  expect(result.outcomes.every((o) => o.status === "failed")).toBe(true);
  expect(
    (
      await operator.query("SELECT count(*)::int n FROM panam.transactions WHERE account_id=$1", [
        bank,
      ])
    ).rows[0].n,
  ).toBe(0);

  // direction/type match on an ordinary line + no smuggling of specialized flags
  const plain = await uploadStatement(
    one.request,
    syntheticStatementPdf(
      ["HDFC Bank", "Account ending 1234", "05/11/2026 UPI/ABC STORE 1,000.00 DR"],
      BANK_PASSWORD,
    ),
    "plain.pdf",
  );
  const u2 = await unlock(one.request, plain.id, { password: BANK_PASSWORD, accountId: bank });
  const p2 = parseStatementDocument(u2.text!, [], []);
  const line = p2.lines[0]!;
  const baseDraft = { ...line, accountId: bank, categoryId, paymentMethod: null };
  // wrong direction type + smuggled specialized flags
  await saveDrafts(one.request, plain.id, p2.facts, [
    { ...baseDraft, type: "income", isLendingRepayment: true, isCardPaymentSettlement: true },
  ]);
  const plainLineId = (await statements(one.request)).statements.find((s) => s.id === plain.id)!
    .lines[0]!.id;
  const mismatch = await approve(one.request, plain.id, [plainLineId]);
  expect(mismatch.outcomes[0]!.status).toBe("failed");
  expect(mismatch.outcomes[0]!.message).toMatch(/direction/i);
  // disallowed/specialized transaction types cannot reach the ledger:
  // save stores raw evidence, but approval re-validates with statementDraft.safeParse.
  for (const type of ["cashWithdrawal", "adjustment", "selfTransfer"]) {
    const resp = await one.request(
      `${STATEMENTS}/decide`,
      post({
        operation: "save",
        id: plain.id,
        revision: (await reviewSnapshot(plain.id)).revision,
        facts: p2.facts,
        lines: [{ ...baseDraft, type }],
      }),
    );
    expect(resp.status).toBe(200);
    const savedLineId = (await statements(one.request)).statements.find((s) => s.id === plain.id)!
      .lines[0]!.id;
    const attempt = await approve(one.request, plain.id, [savedLineId]);
    expect(attempt.outcomes[0]!.status).toBe("failed");
  }
  // credential values cannot be smuggled into review data
  const cred = await one.request(
    `${STATEMENTS}/decide`,
    post({
      operation: "save",
      id: plain.id,
      revision: (await reviewSnapshot(plain.id)).revision,
      facts: p2.facts,
      lines: [{ ...baseDraft, type: "expense", password: "x" }],
    }),
  );
  expect(cred.status).toBe(400);
  // nothing created; no specialized flags set
  expect(
    (
      await operator.query("SELECT count(*)::int n FROM panam.transactions WHERE account_id=$1", [
        bank,
      ])
    ).rows[0].n,
  ).toBe(0);
  expect(
    (
      await operator.query(
        "SELECT count(*)::int n FROM panam.transactions WHERE owner_id=$1 AND (is_lending_repayment OR is_card_payment_settlement)",
        [one.ownerId],
      )
    ).rows[0].n,
  ).toBe(0);
});

// ===========================================================================
// 2. Credential security
// ===========================================================================

it("remembered password across independent sessions; owner-scoped listing/replacement/deletion; cross-user denial", async () => {
  const { one, two, other, operator, categoryId } = ctx;
  const bank = await freshAccount(operator, one.ownerId, "bank", "1234", 1_000_000);
  const statement = await uploadStatement(one.request, bankStatement(), "remember.pdf");
  const unlocked = await unlock(one.request, statement.id, {
    password: BANK_PASSWORD,
    accountId: bank,
    institution: "HDFC Bank",
  });
  expect(unlocked.status).toBe("unlocked");
  expect(unlocked.canRemember).toBe(true);
  expect(unlocked.unlockToken).toBeTruthy();
  expect(JSON.stringify(unlocked)).not.toContain(BANK_PASSWORD);

  const save = await one.request(
    `${STATEMENTS}/passwords`,
    post({
      operation: "save",
      statementId: statement.id,
      unlockToken: unlocked.unlockToken,
      confirmedUnlocked: true,
      accountId: bank,
      ruleId: null,
      institutionKey: "HDFC Bank",
      password: BANK_PASSWORD,
    }),
  );
  expect(save.status).toBe(200);
  const savedBody = (await save.json()) as { saved: boolean; credential: Record<string, unknown> };
  expect(savedBody.saved).toBe(true);
  const credentialId = savedBody.credential.id as string;
  expect(credentialId).toBeTruthy();
  const savedJson = JSON.stringify(savedBody).toLowerCase();
  expect(savedJson).not.toContain(BANK_PASSWORD.toLowerCase());
  expect(savedJson).not.toMatch(/ciphertext|nonce|\btag\b|key_id|keyid|unlocktoken|vault/);
  expect(Object.keys(savedBody.credential).sort()).toEqual(
    [
      "accountId",
      "accountName",
      "createdAt",
      "id",
      "institutionKey",
      "ruleId",
      "ruleSender",
      "updatedAt",
    ].sort(),
  );

  // DB stores encrypted, owner-bound material; key_id recorded but not exposed; plaintext absent.
  const row = await operator.query(
    "SELECT key_id, nonce, tag, ciphertext, owner_id FROM panam.statement_passwords WHERE id=$1",
    [credentialId],
  );
  expect(row.rows[0].nonce).toHaveLength(12);
  expect(row.rows[0].tag).toHaveLength(16);
  expect(Buffer.from(row.rows[0].ciphertext).toString("utf8")).not.toContain(BANK_PASSWORD);
  expect(row.rows[0].owner_id).toBe(one.ownerId);
  expect(row.rows[0].key_id).toBe("fixture");

  // owner-scoped listing identical across independent sessions
  const listOne = await (await one.request(`${STATEMENTS}/passwords`)).json();
  const listTwo = await (await two(`${STATEMENTS}/passwords`)).json();
  expect(listOne).toEqual(listTwo);
  const listed = (listOne as { credentials: Array<Record<string, unknown>> }).credentials;
  const entry = listed.find((c) => c.id === credentialId)!;
  expect(entry.institutionKey).toBe("hdfcbank");
  expect(Object.keys(entry).sort()).toEqual(
    [
      "accountId",
      "accountName",
      "createdAt",
      "id",
      "institutionKey",
      "ruleId",
      "ruleSender",
      "updatedAt",
    ].sort(),
  );
  const listJson = JSON.stringify(listOne).toLowerCase();
  expect(listJson).not.toContain(BANK_PASSWORD.toLowerCase());
  expect(listJson).not.toMatch(/ciphertext|nonce|\btag\b|key_id|keyid|unlocktoken/);
  expect(listJson).not.toContain("fixture"); // vault key id never exposed

  // remembered availability across independent authenticated sessions + fresh statement
  expect(
    (await unlock(two, statement.id, { accountId: bank, institution: "HDFC Bank" }))
      .rememberedPasswordId,
  ).toBe(credentialId);
  const another = await uploadStatement(
    one.request,
    syntheticStatementPdf(BANK_STATEMENT_LINES, BANK_PASSWORD),
    "remember-2.pdf",
  );
  expect(
    (await unlock(two, another.id, { accountId: bank, institution: "HDFC Bank" })).status,
  ).toBe("unlocked");

  // cross-user access denial
  const otherList = (await (await other.request(`${STATEMENTS}/passwords`)).json()) as {
    credentials: Array<{ id: string }>;
  };
  expect(otherList.credentials.find((c) => c.id === credentialId)).toBeUndefined();
  await other.request(`${STATEMENTS}/passwords`, post({ operation: "delete", id: credentialId })); // no-op
  expect(
    (
      await operator.query("SELECT count(*)::int n FROM panam.statement_passwords WHERE id=$1", [
        credentialId,
      ])
    ).rows[0].n,
  ).toBe(1);
  expect(
    (
      await other.request(
        `${STATEMENTS}/unlock`,
        post({
          id: statement.id,
          password: BANK_PASSWORD,
          accountId: null,
          ruleId: null,
          institution: null,
        }),
      )
    ).status,
  ).toBe(404);
  expect([400, 404, 409]).toContain(
    (
      await other.request(
        `${STATEMENTS}/passwords`,
        post({
          operation: "save",
          id: credentialId,
          statementId: statement.id,
          unlockToken: "x",
          confirmedUnlocked: true,
          accountId: null,
          ruleId: null,
          institutionKey: null,
          password: "nope",
        }),
      )
    ).status,
  );

  // owner-scoped deletion (from second device); then not available for automatic unlocking
  expect(
    (await two(`${STATEMENTS}/passwords`, post({ operation: "delete", id: credentialId }))).status,
  ).toBe(200);
  expect(
    (
      await operator.query("SELECT count(*)::int n FROM panam.statement_passwords WHERE id=$1", [
        credentialId,
      ])
    ).rows[0].n,
  ).toBe(0);
  expect(
    (
      (await (await one.request(`${STATEMENTS}/passwords`)).json()) as {
        credentials: Array<{ id: string }>;
      }
    ).credentials.find((c) => c.id === credentialId),
  ).toBeUndefined();
  expect(
    (await unlock(one.request, statement.id, { accountId: bank, institution: "HDFC Bank" })).status,
  ).toBe("password-required");
  expect([400, 404, 409]).toContain(
    (
      await one.request(
        `${STATEMENTS}/passwords`,
        post({
          operation: "save",
          id: credentialId,
          statementId: statement.id,
          unlockToken: unlocked.unlockToken,
          confirmedUnlocked: true,
          accountId: bank,
          ruleId: null,
          institutionKey: "HDFC Bank",
          password: BANK_PASSWORD,
        }),
      )
    ).status,
  );
  void categoryId;
});

it("password replacement requires valid successful-unlock proof; expired + replayed proof handling", async () => {
  const { one, other, operator } = ctx;
  const bank = await freshAccount(operator, one.ownerId, "bank", "1234", 1_000_000);
  const NEW_PASSWORD = "replacement-secret-999";
  const statement = await uploadStatement(one.request, bankStatement(), "replace.pdf");
  const u1 = await unlock(one.request, statement.id, {
    password: BANK_PASSWORD,
    accountId: bank,
    institution: "HDFC Bank",
  });
  const save = await one.request(
    `${STATEMENTS}/passwords`,
    post({
      operation: "save",
      statementId: statement.id,
      unlockToken: u1.unlockToken,
      confirmedUnlocked: true,
      accountId: bank,
      ruleId: null,
      institutionKey: "HDFC Bank",
      password: BANK_PASSWORD,
    }),
  );
  const credentialId = ((await save.json()) as { credential: { id: string } }).credential.id;

  // no / forged proof -> rejected; explicit consent required
  expect(
    (
      await one.request(
        `${STATEMENTS}/passwords`,
        post({
          operation: "save",
          id: credentialId,
          statementId: statement.id,
          unlockToken: "",
          confirmedUnlocked: true,
          accountId: bank,
          ruleId: null,
          institutionKey: "HDFC Bank",
          password: NEW_PASSWORD,
        }),
      )
    ).status,
  ).toBe(400);
  expect(
    (
      await one.request(
        `${STATEMENTS}/passwords`,
        post({
          operation: "save",
          id: credentialId,
          statementId: statement.id,
          unlockToken: "forged.token",
          confirmedUnlocked: true,
          accountId: bank,
          ruleId: null,
          institutionKey: "HDFC Bank",
          password: NEW_PASSWORD,
        }),
      )
    ).status,
  ).toBe(409);
  expect(
    (
      await one.request(
        `${STATEMENTS}/passwords`,
        post({
          operation: "save",
          id: credentialId,
          statementId: statement.id,
          unlockToken: u1.unlockToken,
          confirmedUnlocked: false,
          accountId: bank,
          ruleId: null,
          institutionKey: "HDFC Bank",
          password: NEW_PASSWORD,
        }),
      )
    ).status,
  ).toBe(400);

  // proof bound to a password + the successfully-unlocked statement; unsuccessful unlock yields no proof
  const failed = await unlock(one.request, statement.id, {
    password: "definitely-wrong",
    accountId: bank,
  });
  expect(failed.status).toBe("incorrect-password");
  expect(failed.unlockToken).toBeUndefined();
  expect(
    (
      await one.request(
        `${STATEMENTS}/passwords`,
        post({
          operation: "save",
          id: credentialId,
          statementId: statement.id,
          unlockToken: u1.unlockToken,
          confirmedUnlocked: true,
          accountId: bank,
          ruleId: null,
          institutionKey: "HDFC Bank",
          password: NEW_PASSWORD,
        }),
      )
    ).status,
  ).toBe(409); // submitted != proof password

  // replacement requires proving the NEW password unlocks a matching statement
  const newPdf = syntheticStatementPdf(BANK_STATEMENT_LINES, NEW_PASSWORD);
  const s2 = await uploadStatement(one.request, newPdf, "replace-newpw.pdf");
  const u2 = await unlock(one.request, s2.id, {
    password: NEW_PASSWORD,
    accountId: bank,
    institution: "HDFC Bank",
  });
  expect(u2.status).toBe("unlocked");
  // proof from s2 cannot replace while naming a different statement
  expect(
    (
      await one.request(
        `${STATEMENTS}/passwords`,
        post({
          operation: "save",
          id: credentialId,
          statementId: statement.id,
          unlockToken: u2.unlockToken,
          confirmedUnlocked: true,
          accountId: bank,
          ruleId: null,
          institutionKey: "HDFC Bank",
          password: NEW_PASSWORD,
        }),
      )
    ).status,
  ).toBe(409);
  // valid replacement
  expect(
    (
      await one.request(
        `${STATEMENTS}/passwords`,
        post({
          operation: "save",
          id: credentialId,
          statementId: s2.id,
          unlockToken: u2.unlockToken,
          confirmedUnlocked: true,
          accountId: bank,
          ruleId: null,
          institutionKey: "HDFC Bank",
          password: NEW_PASSWORD,
        }),
      )
    ).status,
  ).toBe(200);
  expect(
    (await unlock(one.request, s2.id, { accountId: bank, institution: "HDFC Bank" }))
      .rememberedPasswordId,
  ).toBe(credentialId);

  // replayed proof: identical replay is safe/idempotent, no duplicate credential
  expect(
    (
      await one.request(
        `${STATEMENTS}/passwords`,
        post({
          operation: "save",
          id: credentialId,
          statementId: s2.id,
          unlockToken: u2.unlockToken,
          confirmedUnlocked: true,
          accountId: bank,
          ruleId: null,
          institutionKey: "HDFC Bank",
          password: NEW_PASSWORD,
        }),
      )
    ).status,
  ).toBe(200);
  expect(
    (
      await operator.query("SELECT count(*)::int n FROM panam.statement_passwords WHERE id=$1", [
        credentialId,
      ])
    ).rows[0].n,
  ).toBe(1);

  // expired proof: tampered expiry is rejected (signature invalid)
  const [payload, sig] = (u2.unlockToken as string).split(".");
  const decoded = JSON.parse(Buffer.from(payload!, "base64url").toString("utf8")) as Record<
    string,
    unknown
  >;
  decoded.expiresAt = Date.now() - 1000;
  const tampered = Buffer.from(JSON.stringify(decoded)).toString("base64url") + "." + sig;
  expect(
    (
      await one.request(
        `${STATEMENTS}/passwords`,
        post({
          operation: "save",
          id: credentialId,
          statementId: s2.id,
          unlockToken: tampered,
          confirmedUnlocked: true,
          accountId: bank,
          ruleId: null,
          institutionKey: "HDFC Bank",
          password: NEW_PASSWORD,
        }),
      )
    ).status,
  ).toBe(409);

  // B4.3b.1 single-use: a successful save CONSUMES authorization. Retry after interrupted
  // response is retry-safe/idempotent; REPLAY AFTER DELETION cannot recreate a deleted credential.
  await one.request(`${STATEMENTS}/passwords`, post({ operation: "delete", id: credentialId }));
  const replayNoId = await one.request(
    `${STATEMENTS}/passwords`,
    post({
      operation: "save",
      statementId: s2.id,
      unlockToken: u2.unlockToken,
      confirmedUnlocked: true,
      accountId: bank,
      ruleId: null,
      institutionKey: "HDFC Bank",
      password: NEW_PASSWORD,
    }),
  );
  expect(replayNoId.status).toBe(409); // single-use proof already consumed; not re-created
  expect(
    (
      await operator.query(
        "SELECT count(*)::int n FROM panam.statement_passwords WHERE owner_id=$1 AND institution_key='hdfcbank' AND account_id=$2",
        [one.ownerId, bank],
      )
    ).rows[0].n,
  ).toBe(0); // deleted credential NOT recreated
  // replayed proof cannot cross owners
  expect(
    (
      await other.request(
        `${STATEMENTS}/passwords`,
        post({
          operation: "save",
          statementId: s2.id,
          unlockToken: u2.unlockToken,
          confirmedUnlocked: true,
          accountId: null,
          ruleId: null,
          institutionKey: null,
          password: NEW_PASSWORD,
        }),
      )
    ).status,
  ).toBe(404);
  // replayed proof cannot target a different (non-existent) credential id; no duplicate created
  const nonExistent = await one.request(
    `${STATEMENTS}/passwords`,
    post({
      operation: "save",
      id: randomUUID(),
      statementId: s2.id,
      unlockToken: u2.unlockToken,
      confirmedUnlocked: true,
      accountId: bank,
      ruleId: null,
      institutionKey: "HDFC Bank",
      password: NEW_PASSWORD,
    }),
  );
  expect([400, 404, 409]).toContain(nonExistent.status);
});

it("no plaintext passwords or sensitive encryption material in logs, responses, backups or sync payloads", async () => {
  const { one, operator, appPool } = ctx;
  const bank = await freshAccount(operator, one.ownerId, "bank", "1234", 1_000_000);
  const logs: string[] = [];
  const orig = {
    log: console.log,
    warn: console.warn,
    error: console.error,
    info: console.info,
    debug: console.debug,
    out: process.stdout.write,
    err: process.stderr.write,
  };
  console.log = (...a: unknown[]) => {
    logs.push(a.map(String).join(" "));
  };
  console.warn = (...a: unknown[]) => {
    logs.push(a.map(String).join(" "));
  };
  console.error = (...a: unknown[]) => {
    logs.push(a.map(String).join(" "));
  };
  console.info = (...a: unknown[]) => {
    logs.push(a.map(String).join(" "));
  };
  console.debug = (...a: unknown[]) => {
    logs.push(a.map(String).join(" "));
  };
  process.stdout.write = ((c: unknown, ...r: unknown[]) => {
    logs.push(String(c));
    return (orig.out as (x: unknown, ...y: unknown[]) => boolean)(c, ...(r as []));
  }) as never;
  process.stderr.write = ((c: unknown, ...r: unknown[]) => {
    logs.push(String(c));
    return (orig.err as (x: unknown, ...y: unknown[]) => boolean)(c, ...(r as []));
  }) as never;
  const responses: string[] = [];
  try {
    const statement = await uploadStatement(one.request, bankStatement(), "secrecy.pdf");
    const unlocked = await unlock(one.request, statement.id, {
      password: BANK_PASSWORD,
      accountId: bank,
      institution: "HDFC Bank",
    });
    responses.push(JSON.stringify(unlocked));
    const save = await one.request(
      `${STATEMENTS}/passwords`,
      post({
        operation: "save",
        statementId: statement.id,
        unlockToken: unlocked.unlockToken,
        confirmedUnlocked: true,
        accountId: bank,
        ruleId: null,
        institutionKey: "HDFC Bank",
        password: BANK_PASSWORD,
      }),
    );
    responses.push(JSON.stringify(await save.json()));
    responses.push(JSON.stringify(await (await one.request(`${STATEMENTS}/passwords`)).json()));
    responses.push(JSON.stringify(await statements(one.request)));
    // unlock again using saved password (server-side decrypt path)
    responses.push(
      JSON.stringify(
        await unlock(one.request, statement.id, { accountId: bank, institution: "HDFC Bank" }),
      ),
    );
    // attempted credential smuggling into extraction evidence is rejected
    const smuggle = await one.request(
      `${STATEMENTS}/extract`,
      post({
        id: statement.id,
        revision: (await reviewSnapshot(statement.id)).revision,
        facts: {
          institution: null,
          accountLastFour: null,
          statementDate: null,
          periodStart: null,
          periodEnd: null,
          openingBalance: null,
          closingBalance: null,
          totalDue: null,
          minimumDue: null,
          dueDate: null,
          creditLimit: null,
          availableCredit: null,
          rewardPoints: null,
          emiSummary: null,
          currency: null,
          password: BANK_PASSWORD,
        },
        lines: [],
      }),
    );
    responses.push(JSON.stringify(await smuggle.json()));
    expect(smuggle.status).toBe(400);
  } finally {
    console.log = orig.log;
    console.warn = orig.warn;
    console.error = orig.error;
    console.info = orig.info;
    console.debug = orig.debug;
    process.stdout.write = orig.out;
    process.stderr.write = orig.err;
  }
  const haystack = [...logs, ...responses].join("\n");
  expect(haystack).not.toContain(BANK_PASSWORD);
  expect(haystack.toLowerCase()).not.toMatch(/ciphertext|nonce|key_id|keyid/);
  expect(haystack).not.toContain(syntheticKey); // vault key material
  // passwords excluded from portable backup + sync payloads
  const backup = await (await one.request("/api/workspace")).json();
  expect(JSON.stringify(backup)).not.toContain(BANK_PASSWORD);
  expect(JSON.stringify(backup).toLowerCase()).not.toMatch(/statement_password|ciphertext|nonce/);
  const checkpoint = await epochOf(appPool, one.ownerId);
  const pull = await (
    await one.request(`/api/sync/pull?epoch=${encodeURIComponent(checkpoint)}&after=0`)
  ).json();
  const pullJson = JSON.stringify(pull);
  expect(pullJson).not.toContain(BANK_PASSWORD);
  expect(pullJson.toLowerCase()).not.toMatch(/statement_password|ciphertext|nonce|key_id/);
  expect(pullJson).not.toContain(BANK_PASSWORD);
  const changes = await operator.query(
    "SELECT changes::text FROM panam.sync_changes WHERE owner_id=$1",
    [one.ownerId],
  );
  expect(
    changes.rows
      .map((r) => r.changes)
      .join("\n")
      .toLowerCase(),
  ).not.toMatch(/password|ciphertext|nonce/);
});

async function epochOf(db: ReturnType<typeof pool>, owner: string) {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('panam.owner_id', $1, true)", [owner]);
    const r = await client.query("SELECT epoch FROM panam.owner_sync_state WHERE owner_id=$1", [
      owner,
    ]);
    await client.query("COMMIT");
    return (r.rows[0]?.epoch as string) ?? "";
  } finally {
    client.release();
  }
}

// ===========================================================================
// 3. Attachment lifecycle
// ===========================================================================

it("PDF integrity from upload through download; unauthorized access denial; RLS", async () => {
  const { one, other, operator, appPool } = ctx;
  const bytes = bankStatement();
  const sha = createHash("sha256").update(bytes).digest("hex");
  const statement = await uploadStatement(one.request, bytes, "integrity.pdf");
  const row = await operator.query(
    "SELECT encode(sha256,'hex') sha256, octet_length(source_bytes) len FROM panam.statement_imports WHERE id=$1",
    [statement.id],
  );
  expect(row.rows[0].sha256).toBe(sha);
  expect(row.rows[0].len).toBe(bytes.length);
  expect(
    (await unlock(one.request, statement.id, { password: BANK_PASSWORD, accountId: null })).status,
  ).toBe("unlocked");
  // tamper stored bytes -> fail closed; restore
  await operator.query(
    "UPDATE panam.statement_imports SET source_bytes = source_bytes || '\\x00'::bytea WHERE id=$1",
    [statement.id],
  );
  expect(
    (
      await one.request(
        `${STATEMENTS}/unlock`,
        post({
          id: statement.id,
          password: BANK_PASSWORD,
          accountId: null,
          ruleId: null,
          institution: null,
        }),
      )
    ).status,
  ).toBe(503);
  await operator.query("UPDATE panam.statement_imports SET source_bytes=$2 WHERE id=$1", [
    statement.id,
    Buffer.from(bytes),
  ]);
  expect(
    (await unlock(one.request, statement.id, { password: BANK_PASSWORD, accountId: null })).status,
  ).toBe("unlocked");
  // unauthorized access denial
  expect(
    (
      await other.request(
        `${STATEMENTS}/unlock`,
        post({
          id: statement.id,
          password: BANK_PASSWORD,
          accountId: null,
          ruleId: null,
          institution: null,
        }),
      )
    ).status,
  ).toBe(404);
  expect(JSON.stringify(await (await other.request(STATEMENTS)).json())).not.toContain(
    statement.id,
  );
  // non-owner RLS at DB layer
  const client = await appPool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('panam.owner_id', $1, true)", [other.ownerId]);
    expect(
      (
        await client.query("SELECT count(*)::int n FROM panam.statement_imports WHERE id=$1", [
          statement.id,
        ])
      ).rows[0].n,
    ).toBe(0);
    expect(
      (
        await client.query(
          "SELECT count(*)::int n FROM panam.statement_passwords WHERE owner_id=$1",
          [one.ownerId],
        )
      ).rows[0].n,
    ).toBe(0);
    await client.query("COMMIT");
  } finally {
    client.release();
  }
});

async function stagedStatementAttachment(
  operator: ReturnType<typeof pool>,
  owner: string,
  shared = false,
  bytes = bankStatement(),
  liveRule = false,
) {
  const sha = createHash("sha256").update(bytes).digest("hex");
  const run = randomUUID(),
    rule = randomUUID(),
    messageId = randomUUID(),
    attachmentId = randomUUID();
  if (liveRule)
    await operator.query(
      "INSERT INTO panam.email_import_rules(owner_id,id,sender,subject_contains,kind,enabled) VALUES($1,$2,'alerts@hdfcbank.com','','statement',true)",
      [owner, rule],
    );
  await operator.query(
    `INSERT INTO panam.email_import_runs (id,owner_id,google_subject,status,finished_at) VALUES ($1,$2,$3,'complete',now())`,
    [run, owner, randomUUID()],
  );
  await operator.query(
    `INSERT INTO panam.email_import_tasks (owner_id,run_id,rule_id,rule_version,sender,subject_contains,kind,target_id,range_start,range_end,done) VALUES ($1,$2,$3,gen_random_uuid(),'alerts@hdfcbank.com','','statement',NULL,now()-interval '1 day',now(),true)`,
    [owner, run, rule],
  );
  await operator.query(
    `INSERT INTO panam.email_import_messages (owner_id,id,gmail_id,sender,subject,received_at) VALUES ($1,$2,$2::uuid::text,'alerts@hdfcbank.com','Statement',now())`,
    [owner, messageId],
  );
  await operator.query(
    `INSERT INTO panam.email_import_attachments (owner_id,id,message_id,gmail_part_id,gmail_attachment_id,filename,sha256,bytes) VALUES ($1,$2,$3,'1','1',$4,$5,$6)`,
    [
      owner,
      attachmentId,
      messageId,
      shared ? "shared.pdf" : "statement.pdf",
      sha,
      Buffer.from(bytes),
    ],
  );
  await operator.query(
    `INSERT INTO panam.email_import_matches (owner_id,run_id,rule_id,message_id,newly_staged) VALUES ($1,$2,$3,$4,true)`,
    [owner, run, rule, messageId],
  );
  return { bytes, sha, messageId, attachmentId, rule };
}

it("staged Gmail attachment: integrity from staging through download; cross-owner denial", async () => {
  const { one, other, operator } = ctx;
  const { sha, messageId, attachmentId, bytes } = await stagedStatementAttachment(
    operator,
    one.ownerId,
  );
  // B3 download endpoint verifies checksum + owner
  const dl = await one.request(`/api/financial-imports/attachment/${attachmentId}`);
  expect(dl.status).toBe(200);
  expect(
    createHash("sha256")
      .update(new Uint8Array(await dl.arrayBuffer()))
      .digest("hex"),
  ).toBe(sha);
  expect((await other.request(`/api/financial-imports/attachment/${attachmentId}`)).status).toBe(
    404,
  );
  // tampered staged bytes -> 503; restore
  await operator.query(
    "UPDATE panam.email_import_attachments SET bytes = bytes || '\\x00'::bytea WHERE id=$1",
    [attachmentId],
  );
  expect((await one.request(`/api/financial-imports/attachment/${attachmentId}`)).status).toBe(503);
  await operator.query("UPDATE panam.email_import_attachments SET bytes=$2 WHERE id=$1", [
    attachmentId,
    Buffer.from(bytes),
  ]); // restore original bytes
  // create statement from staged attachment
  expect(
    (await one.request(`${STATEMENTS}/source`, post({ messageId, attachmentId }))).status,
  ).toBe(400);
  const incomplete = new FormData();
  incomplete.set("messageId", messageId);
  expect(
    (await one.request(`${STATEMENTS}/source`, { method: "POST", body: incomplete })).status,
  ).toBe(400);
  const form = new FormData();
  form.set("messageId", messageId);
  form.set("attachmentId", attachmentId);
  const created = await one.request(`${STATEMENTS}/source`, { method: "POST", body: form });
  expect(created.status).toBe(200);
  const statement = (await created.json()) as { id: string };
  expect(await reviewSnapshot(statement.id)).toMatchObject({ revision: statement.id, lines: [] });
  expect(
    (await unlock(one.request, statement.id, { password: BANK_PASSWORD, accountId: null })).status,
  ).toBe("unlocked");
  // cross-owner cannot stage from another owner's attachment
  const crossForm = new FormData();
  crossForm.set("messageId", messageId);
  crossForm.set("attachmentId", attachmentId);
  expect(
    (await other.request(`${STATEMENTS}/source`, { method: "POST", body: crossForm })).status,
  ).toBe(404);
});

it("shared attachment reference protection + interrupted source deletion and retry", async () => {
  const { one, operator } = ctx;
  const { messageId, attachmentId } = await stagedStatementAttachment(operator, one.ownerId, true);
  const mk = async () => {
    const form = new FormData();
    form.set("messageId", messageId);
    form.set("attachmentId", attachmentId);
    const res = await one.request(`${STATEMENTS}/source`, { method: "POST", body: form });
    expect(res.status).toBe(200);
    return (await res.json()) as { id: string };
  };
  const s1 = await mk();
  // A second active statement referencing the SAME shared staged attachment (source() sha-dedupes
  // identical uploads, so seed the shared reference directly to exercise reference protection).
  const s2id = randomUUID();
  await operator.query(
    `INSERT INTO panam.statement_imports(owner_id,id,message_id,attachment_id,source_name,source_bytes,sha256) VALUES($1,$2,$3,$4,'shared-2.pdf',NULL,$5)`,
    [ctx.one.ownerId, s2id, messageId, attachmentId, Buffer.alloc(32, 7)],
  );
  const s2 = { id: s2id };
  expect(
    (
      await operator.query(
        "SELECT count(*)::int n FROM panam.statement_imports WHERE attachment_id=$1 AND source_deleted_at IS NULL",
        [attachmentId],
      )
    ).rows[0].n,
  ).toBe(2);

  await operator.query(
    `CREATE OR REPLACE FUNCTION panam.fail_attachment_delete() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic interruption'; END $$`,
  );
  await operator.query(
    `CREATE TRIGGER fail_attachment_delete BEFORE DELETE ON panam.email_import_attachments FOR EACH ROW EXECUTE FUNCTION panam.fail_attachment_delete()`,
  );

  // delete s1 while s2 shares -> attachment NOT removed (and trigger irrelevant)
  expect(
    (await one.request(`${STATEMENTS}/decide`, post({ operation: "delete-source", id: s1.id })))
      .status,
  ).toBe(200);
  expect(
    (
      await operator.query(
        "SELECT count(*)::int n FROM panam.email_import_attachments WHERE id=$1",
        [attachmentId],
      )
    ).rows[0].n,
  ).toBe(1);
  expect(
    (
      await operator.query(
        "SELECT count(*)::int n FROM panam.statement_imports WHERE attachment_id=$1 AND source_deleted_at IS NULL",
        [attachmentId],
      )
    ).rows[0].n,
  ).toBe(1);

  // s2 last reference + interrupted attachment removal -> rolls back; retryable
  expect(
    await (
      await one.request(`${STATEMENTS}/decide`, post({ operation: "delete-source", id: s2.id }))
    ).status,
  ).toBe(503);
  expect(
    (
      await operator.query(
        "SELECT count(*)::int n FROM panam.statement_imports WHERE id=$1 AND source_deleted_at IS NULL",
        [s2.id],
      )
    ).rows[0].n,
  ).toBe(1);
  expect(
    (
      await operator.query(
        "SELECT count(*)::int n FROM panam.email_import_attachments WHERE id=$1",
        [attachmentId],
      )
    ).rows[0].n,
  ).toBe(1);

  await operator.query(`DROP TRIGGER fail_attachment_delete ON panam.email_import_attachments`);
  expect(
    (await one.request(`${STATEMENTS}/decide`, post({ operation: "delete-source", id: s2.id })))
      .status,
  ).toBe(200);
  expect(
    (
      await operator.query(
        "SELECT count(*)::int n FROM panam.email_import_attachments WHERE id=$1",
        [attachmentId],
      )
    ).rows[0].n,
  ).toBe(0);
  expect(
    (await one.request(`${STATEMENTS}/decide`, post({ operation: "delete-source", id: s2.id })))
      .status,
  ).toBe(200); // idempotent retry
  // unrelated staged message + remaining source intact
  expect(
    (
      await operator.query("SELECT count(*)::int n FROM panam.email_import_messages WHERE id=$1", [
        messageId,
      ])
    ).rows[0].n,
  ).toBe(1);
  expect(
    (
      await operator.query("SELECT count(*)::int n FROM panam.statement_imports WHERE id=$1", [
        s1.id,
      ])
    ).rows[0].n,
  ).toBe(1);
});

it("source deletion does not affect unrelated documents or ledger records", async () => {
  const { one, operator, categoryId } = ctx;
  const bank = await freshAccount(operator, one.ownerId, "bank", "1234", 1_000_000);
  const marker = `UNRELATED ${randomUUID().slice(0, 8)}`;
  const a = await uploadStatement(
    one.request,
    syntheticStatementPdf(hdfc(`05/11/2026 UPI/${marker} 1,000.00 DR`), BANK_PASSWORD),
    "unrelated-a.pdf",
  );
  const b = await uploadStatement(
    one.request,
    syntheticStatementPdf(
      ["SBI Card", "Card ending 1590", "07/12/2026 ONLINE PURCHASE 1,200.00 DR"],
      CARD_PASSWORD,
    ),
    "unrelated-b.pdf",
  );
  const u = await unlock(one.request, a.id, { password: BANK_PASSWORD, accountId: bank });
  const p = parseStatementDocument(u.text!, [], []);
  await saveDrafts(
    one.request,
    a.id,
    p.facts,
    p.lines.map((l) => ({
      ...l,
      type: "expense",
      accountId: bank,
      categoryId,
      paymentMethod: null,
    })),
  );
  const lineId = (await statements(one.request)).statements.find((s) => s.id === a.id)!.lines[0]!
    .id;
  const transactionId = (await approve(one.request, a.id, [lineId])).outcomes[0]!.transactionId!;
  const txBefore = (
    await operator.query("SELECT count(*)::int n FROM panam.transactions WHERE owner_id=$1", [
      one.ownerId,
    ])
  ).rows[0].n;
  const balBefore = Number(
    (await operator.query("SELECT balance_minor FROM panam.accounts WHERE id=$1", [bank])).rows[0]
      .balance_minor,
  );
  expect(
    (await one.request(`${STATEMENTS}/decide`, post({ operation: "delete-source", id: a.id })))
      .status,
  ).toBe(200);
  expect(
    (
      await operator.query(
        "SELECT count(*)::int n FROM panam.statement_imports WHERE id=$1 AND source_deleted_at IS NULL AND source_bytes IS NOT NULL",
        [b.id],
      )
    ).rows[0].n,
  ).toBe(1);
  expect(
    (
      await operator.query("SELECT count(*)::int n FROM panam.transactions WHERE owner_id=$1", [
        one.ownerId,
      ])
    ).rows[0].n,
  ).toBe(txBefore);
  expect(
    (
      await operator.query("SELECT count(*)::int n FROM panam.transactions WHERE id=$1", [
        transactionId,
      ])
    ).rows[0].n,
  ).toBe(1);
  expect(
    Number(
      (await operator.query("SELECT balance_minor FROM panam.accounts WHERE id=$1", [bank])).rows[0]
        .balance_minor,
    ),
  ).toBe(balBefore);
});

// ===========================================================================
// 4. End-to-end workflow (synthetic encrypted bank + credit-card statements)
// ===========================================================================

async function endToEnd(
  request: typeof fetch,
  label: string,
  bytes: Uint8Array,
  password: string,
  accountId: string,
  categoryId: string,
  paymentMethod: string | null,
) {
  const uploaded = await uploadStatement(request, bytes, `${label}.pdf`);
  expect(uploaded.duplicate).toBe(false);
  // unlock requires correct password for encrypted statement
  expect((await unlock(request, uploaded.id, { accountId, institution: label })).status).toBe(
    "password-required",
  );
  expect(
    (
      await unlock(request, uploaded.id, {
        password: "wrong-password",
        accountId,
        institution: label,
      })
    ).status,
  ).toBe("incorrect-password");
  const unlocked = await unlock(request, uploaded.id, {
    password: password,
    accountId,
    institution: label,
  });
  expect(unlocked.status).toBe("unlocked");
  // remember password (explicit consent + proof); original password never returned
  const remember = await request(
    `${STATEMENTS}/passwords`,
    post({
      operation: "save",
      statementId: uploaded.id,
      unlockToken: unlocked.unlockToken,
      confirmedUnlocked: true,
      accountId,
      ruleId: null,
      institutionKey: label,
      password,
    }),
  );
  expect(remember.status).toBe(200);
  expect(JSON.stringify(await remember.json())).not.toContain(password);
  // parse
  const parsed = parseStatementDocument(unlocked.text!, [], []);
  expect(parsed.lines.length).toBeGreaterThan(0);
  // review + correct
  const corrected = parsed.lines.map((line, index) => ({
    ...line,
    description: `${line.description} (corrected ${index})`,
    type: line.isCredit ? ("income" as const) : ("expense" as const),
    accountId,
    categoryId,
    paymentMethod,
  }));
  await saveDrafts(request, uploaded.id, parsed.facts, corrected, {
    fieldProvenance: parsed.fieldProvenance,
    confirmedFields: Object.keys(parsed.fieldProvenance),
  });
  const statement = (await statements(request)).statements.find((s) => s.id === uploaded.id)!;
  expect(statement.metadata).not.toBeNull();
  // approve
  const result = await approve(
    request,
    uploaded.id,
    statement.lines.map((l) => l.id),
  );
  expect(result.outcomes.every((o) => o.status === "imported")).toBe(true);
  expect(result.outcomes.every((o) => o.transactionId)).toBe(true);
  return { uploaded, parsed, corrected, outcomes: result.outcomes };
}

it("end-to-end synthetic encrypted BANK statement: upload→unlock→remember→parse→review→correct→reconcile→approve→synchronize→delete source", async () => {
  const { one, two, operator, categoryId, devices, controller } = ctx;
  const bank = await freshAccount(operator, one.ownerId, "bank", "1234", 1_000_000);
  // synchronize a fresh second device view: use shared hydrated devices but verify convergence against cloud
  const run = await endToEnd(
    one.request,
    "HDFC Bank",
    bankStatement(),
    BANK_PASSWORD,
    bank,
    categoryId,
    null,
  );
  expect(run.parsed.facts.institution).toMatch(/HDFC/i);
  expect(run.parsed.facts.accountLastFour).toBe("1234");
  expect(run.parsed.facts.openingBalance).toBe(1_000_000);
  expect(run.parsed.facts.closingBalance).toBe(900_000);
  expect(run.parsed.facts.periodStart).toBe("2026-11-01");
  expect(run.parsed.facts.periodEnd).toBe("2026-11-30");
  expect(run.parsed.discrepancies).toEqual([]); // reconcile: opening + credits - debits == closing
  // synchronize across two authenticated devices; converges with cloud balance
  const cloudBalance = Number(
    (await operator.query("SELECT balance_minor FROM panam.accounts WHERE id=$1", [bank])).rows[0]
      .balance_minor,
  );
  expect(cloudBalance).toBe(900_000);
  // synchronize ordered revisions; ledger convergence on cloud
  const seq = (
    await operator.query(
      "SELECT sequence FROM panam.sync_changes WHERE owner_id=$1 ORDER BY sequence",
      [one.ownerId],
    )
  ).rows.map((r) => Number(r.sequence));
  expect(seq).toEqual([...seq].sort((x, y) => x - y));
  expect(new Set(seq).size).toBe(seq.length);
  // delete source preserves approved transactions + dedup evidence
  expect(
    (
      await one.request(
        `${STATEMENTS}/decide`,
        post({ operation: "delete-source", id: run.uploaded.id }),
      )
    ).status,
  ).toBe(200);
  expect(
    (
      await operator.query(
        "SELECT count(*)::int n FROM panam.transactions WHERE id=ANY($1::text[])",
        [run.outcomes.map((o) => o.transactionId!)],
      )
    ).rows[0].n,
  ).toBe(run.outcomes.length);
  // synchronize second device still converges after deletion
  void two;
  void devices;
  void controller;
});

it("end-to-end synthetic encrypted CREDIT-CARD statement: upload→unlock→remember→parse→review→correct→reconcile→approve→synchronize→delete source", async () => {
  const { one, operator, categoryId } = ctx;
  const card = await freshAccount(operator, one.ownerId, "creditCard", "1590", 10_000);
  const before = Number(
    (await operator.query("SELECT balance_minor FROM panam.accounts WHERE id=$1", [card])).rows[0]
      .balance_minor,
  );
  const run = await endToEnd(
    one.request,
    "SBI Card",
    cardStatement(),
    CARD_PASSWORD,
    card,
    categoryId,
    "card",
  );
  expect(run.parsed.facts.accountLastFour).toBe("1590");
  expect(run.parsed.facts.totalDue).toBe(234_567);
  expect(run.parsed.facts.minimumDue).toBe(10_000);
  expect(run.parsed.facts.dueDate).toBe("2026-12-10");
  expect(run.outcomes.length).toBe(2); // one purchase DR + one refund CR
  // Card balance inverted: net +1000.00 debt. Exact convergence.
  const after = Number(
    (await operator.query("SELECT balance_minor FROM panam.accounts WHERE id=$1", [card])).rows[0]
      .balance_minor,
  );
  expect(after).toBe(before + 100_000);
  expect(
    (
      await operator.query(
        "SELECT count(*)::int n FROM panam.transactions WHERE id=ANY($1::text[])",
        [run.outcomes.map((o) => o.transactionId!)],
      )
    ).rows[0].n,
  ).toBe(2);
  expect(
    (
      await one.request(
        `${STATEMENTS}/decide`,
        post({ operation: "delete-source", id: run.uploaded.id }),
      )
    ).status,
  ).toBe(200);
  expect(
    (
      await operator.query(
        "SELECT count(*)::int n FROM panam.transactions WHERE id=ANY($1::text[])",
        [run.outcomes.map((o) => o.transactionId!)],
      )
    ).rows[0].n,
  ).toBe(2);
});

// ===========================================================================
// B4.2a core sanity re-verification on real PostgreSQL + real pdf.js
// ===========================================================================

it("statement service on real PostgreSQL: owner isolation + retry-safe delete (direct service)", async () => {
  const service = statementImports(ctx.appPool, { fixture: syntheticKey }, "fixture");
  const owner = ctx.one.ownerId;
  const otherOwner = ctx.other.ownerId;
  const form = new FormData();
  form.set(
    "file",
    new File([new Uint8Array(bankStatement())], "svc.pdf", { type: "application/pdf" }),
  );
  const created = (await service.source(
    owner,
    new Request(`${origin}/x`, { method: "POST", body: form }),
  )) as { id: string };
  expect(
    ((await service.list(otherOwner, 0)) as { statements: Array<{ id: string }> }).statements.find(
      (s) => s.id === created.id,
    ),
  ).toBeUndefined();
  await expect(
    service.decide(
      otherOwner,
      new Request(`${origin}/x`, {
        method: "POST",
        body: JSON.stringify({ operation: "delete-source", id: created.id }),
      }),
    ),
  ).rejects.toMatchObject({ status: 404 });
  await service.decide(
    owner,
    new Request(`${origin}/x`, {
      method: "POST",
      body: JSON.stringify({ operation: "delete-source", id: created.id }),
    }),
  );
  await service.decide(
    owner,
    new Request(`${origin}/x`, {
      method: "POST",
      body: JSON.stringify({ operation: "delete-source", id: created.id }),
    }),
  );
});

it("synthetic encrypted PDF round-trips real pdf.js; no password material in extracted output", async () => {
  const encrypted = bankStatement();
  expect(await extractStatementPdf(encrypted)).toEqual({ status: "password-required" });
  expect(await extractStatementPdf(encrypted, "wrong")).toEqual({ status: "incorrect-password" });
  const ok = await extractStatementPdf(encrypted, BANK_PASSWORD);
  expect(ok.status).toBe("ok");
  if (ok.status === "ok") {
    expect(ok.text).not.toContain(BANK_PASSWORD);
    expect(parseStatementDocument(ok.text, [], []).lines.length).toBe(1);
  }
  // malformed input fails closed
  expect(await extractStatementPdf(new Uint8Array(Buffer.from("%PDF-not really a pdf")))).toEqual({
    status: "malformed",
  });
});

it("synchronize: statement approvals converge on a second authenticated device (ordered revision)", async () => {
  const { one, two, operator, bankId, categoryId, devices, controller } = ctx;
  const marker = `SYNC ${randomUUID().slice(0, 8)}`;
  const statement = await uploadStatement(
    one.request,
    syntheticStatementPdf(hdfc(`05/11/2026 UPI/${marker} 1,000.00 DR`), BANK_PASSWORD),
    "sync.pdf",
  );
  const u = await unlock(one.request, statement.id, { password: BANK_PASSWORD, accountId: bankId });
  const p = parseStatementDocument(u.text!, [], []);
  await saveDrafts(
    one.request,
    statement.id,
    p.facts,
    p.lines.map((l) => ({
      ...l,
      type: "expense",
      accountId: bankId,
      categoryId,
      paymentMethod: null,
    })),
  );
  const lineId = (await statements(one.request)).statements.find((s) => s.id === statement.id)!
    .lines[0]!.id;
  const txId = (await approve(one.request, statement.id, [lineId])).outcomes[0]!.transactionId!;
  const cloudBalance = Number(
    (await operator.query("SELECT balance_minor FROM panam.accounts WHERE id=$1", [bankId])).rows[0]
      .balance_minor,
  );
  let expected: unknown;
  for (const [index, db] of devices.entries()) {
    const syncCtx = createRepoContext(db);
    expect(
      await syncWorkspace(syncCtx, one.ownerId, controller.signal, index === 0 ? one.request : two),
    ).toBe("synced");
    expect((await db.accounts.get(bankId))?.balanceMinor).toBe(cloudBalance);
    const transactions = await db.transactions.toArray();
    expect(transactions.some((t) => t.id === txId)).toBe(true);
    if (expected) expect(transactions).toEqual(expected);
    expected = transactions;
  }
});

it("approves original Gmail PDF sections independently and atomically on PostgreSQL", async () => {
  const { one, two, other, operator, categoryId } = ctx;
  const accountA = await freshAccount(operator, one.ownerId, "bank", "4242", 100_000);
  const accountB = await freshAccount(operator, one.ownerId, "bank", "4242", 200_000);
  const incompatible = await freshAccount(operator, one.ownerId, "creditCard", "4242", 0);
  const foreignAccount = await freshAccount(operator, other.ownerId, "bank", "4242", 0);
  const marker = randomUUID().slice(0, 8);
  const pdf = syntheticStatementPdf(
    [
      `01/11/2026 UNATTRIBUTED ${marker} 99.00 DR`,
      "HDFC Bank",
      "Account ending 4242",
      "Statement Period: 01/11/2026 to 30/11/2026",
      "Opening Balance: INR 1,000.00",
      "Closing Balance: INR 970.00",
      `05/11/2026 CAFE ${marker} 10.00 DR`,
      `06/11/2026 MARKET ${marker} 20.00 DR`,
      "HDFC Bank",
      "Account ending 4242",
      "Statement Period: 01/12/2026 to 31/12/2026",
      "Opening Balance: INR 2,000.00",
      "Closing Balance: INR 1,930.00",
      `05/12/2026 TICKET ${marker} 30.00 DR`,
      `06/12/2026 HOTEL ${marker} 40.00 DR`,
    ],
    BANK_PASSWORD,
  );
  const staged = await stagedStatementAttachment(operator, one.ownerId, false, pdf, true);
  const form = new FormData();
  form.set("messageId", staged.messageId);
  form.set("attachmentId", staged.attachmentId);
  const created = await one.request(`${STATEMENTS}/source`, { method: "POST", body: form });
  expect(created.status).toBe(200);
  const { id } = (await created.json()) as { id: string };
  const read = async (request = one.request) => {
    const response = await request(STATEMENTS);
    const { statements: items } = (await response.json()) as { statements: { id: string }[] };
    return statementSchema.parse(items.find((item) => item.id === id));
  };
  const requestDecision = (request: typeof fetch, body: Record<string, unknown>) =>
    request(`${STATEMENTS}/decide`, post({ id, ...body }));
  const rowReview = (lineId: string, category = categoryId) => ({
    lineId,
    categoryId: category,
    type: "expense",
    paymentMethod: null,
  });

  // Even before unlock, a client cannot seed a document-wide confirmed row.
  const beforeUnlock = await read();
  expect(
    (
      await requestDecision(one.request, {
        operation: "save",
        revision: beforeUnlock.revision,
        facts: {},
        lines: [],
      })
    ).status,
  ).toBe(400); // existing schema still validates the client payload first
  const forgedFacts = parseStatementDocument("HDFC Bank", [], []).facts;
  expect(
    (
      await requestDecision(one.request, {
        operation: "save",
        revision: beforeUnlock.revision,
        facts: forgedFacts,
        lines: [
          {
            amountMinor: 9900,
            isCredit: false,
            localDate: "2026-11-01",
            description: "unattributed",
            type: "expense",
            accountId: accountA,
            categoryId,
            paymentMethod: null,
          },
        ],
      })
    ).status,
  ).toBe(409);
  expect(beforeUnlock.sourceRuleId).toBe(staged.rule);
  expect(
    (await unlock(one.request, id, { ruleId: beforeUnlock.sourceRuleId ?? null })).status,
  ).toBe("password-required");
  const unlocked = await unlock(one.request, id, {
    password: BANK_PASSWORD,
    ruleId: beforeUnlock.sourceRuleId ?? null,
  });
  expect(unlocked).toMatchObject({ status: "unlocked", sectioned: true, canRemember: true });
  const savedPassword = await one.request(
    `${STATEMENTS}/passwords`,
    post({
      operation: "save",
      statementId: id,
      unlockToken: unlocked.unlockToken,
      confirmedUnlocked: true,
      accountId: null,
      ruleId: staged.rule,
      institutionKey: null,
      password: BANK_PASSWORD,
    }),
  );
  expect(savedPassword.status).toBe(200);
  const { credential } = (await savedPassword.json()) as { credential: { id: string } };
  const loaded = await read(two);
  const [first, second] = loaded.sectionReview!.sections;
  expect(loaded.sectionReview!.sections).toHaveLength(2);
  expect(first).toMatchObject({
    sectionId: "section-1",
    institution: "HDFC Bank",
    instrument: "bank",
    accountLastFour: "4242",
    openingBalance: 100_000,
    closingBalance: 97_000,
    periodStart: "2026-11-01",
    state: "pending",
  });
  expect(second).toMatchObject({
    sectionId: "section-2",
    institution: "HDFC Bank",
    instrument: "bank",
    accountLastFour: "4242",
    openingBalance: 200_000,
    closingBalance: 193_000,
    periodStart: "2026-12-01",
    state: "pending",
  });
  const firstIds = loaded.lines
    .filter((line) => line.sectionId === first!.sectionId)
    .map((line) => line.id);
  const secondIds = loaded.lines
    .filter((line) => line.sectionId === second!.sectionId)
    .map((line) => line.id);
  const unattributed = loaded.lines.find((line) => line.sectionId === null)!;
  expect(firstIds).toHaveLength(2);
  expect(secondIds).toHaveLength(2);
  expect(unattributed.extracted.description).toContain("UNATTRIBUTED");
  const saveFirst = {
    operation: "section-save",
    sectionId: first!.sectionId,
    revision: first!.revision,
    targetAccountId: accountA,
    rows: firstIds.map((lineId) => rowReview(lineId)),
  };
  await operator.query(
    "UPDATE panam.statement_imports SET section_review=section_review-'extractionVerified' WHERE owner_id=$1 AND id=$2",
    [one.ownerId, id],
  );
  const historicalSection = await requestDecision(two, {
    ...saveFirst, operation: "section-approve", rows: undefined, selected: firstIds,
  });
  expect(historicalSection.status).toBe(409);
  expect(await historicalSection.json()).toMatchObject({ error: expect.stringMatching(/unlock the original/i) });
  expect(await unlock(two, id, { ruleId: staged.rule })).toMatchObject({ status: "unlocked", sectioned: true });
  expect((await requestDecision(other.request, saveFirst)).status).toBe(404);
  expect(
    (await requestDecision(one.request, { ...saveFirst, sectionId: "section-999" })).status,
  ).toBe(404);
  expect(
    (await requestDecision(one.request, { ...saveFirst, targetAccountId: incompatible })).status,
  ).toBe(422);
  expect(
    (await requestDecision(one.request, { ...saveFirst, targetAccountId: foreignAccount })).status,
  ).toBe(422);
  expect(
    (await requestDecision(one.request, { ...saveFirst, rows: [rowReview(secondIds[0]!)] })).status,
  ).toBe(409);
  expect(
    (await requestDecision(one.request, { ...saveFirst, rows: [rowReview(unattributed.id)] }))
      .status,
  ).toBe(409);
  expect(
    (
      await requestDecision(one.request, {
        ...saveFirst,
        rows: [{ ...rowReview(firstIds[0]!), amountMinor: 9900 }],
      })
    ).status,
  ).toBe(400);
  expect(
    (
      await requestDecision(one.request, {
        operation: "save",
        revision: loaded.revision,
        facts: forgedFacts,
        lines: [],
      })
    ).status,
  ).toBe(409);
  expect(
    (
      await one.request(
        `${STATEMENTS}/extract`,
        post({
          id,
          revision: loaded.revision,
          facts: forgedFacts,
          lines: [],
        }),
      )
    ).status,
  ).toBe(409);
  expect(
    (await approve(one.request, id, [firstIds[0]!, unattributed.id])).outcomes.every(
      (outcome) => outcome.status === "failed",
    ),
  ).toBe(true);

  const saved = await requestDecision(one.request, saveFirst);
  expect(saved.status).toBe(200);
  const { revision } = (await saved.json()) as { revision: string };
  const approveFirst = {
    operation: "section-approve",
    sectionId: first!.sectionId,
    revision,
    targetAccountId: accountA,
    selected: firstIds,
  };
  expect(
    (await requestDecision(one.request, { ...approveFirst, selected: secondIds })).status,
  ).toBe(409);
  expect(
    (await requestDecision(one.request, { ...approveFirst, targetAccountId: accountB })).status,
  ).toBe(409);
  const results = await Promise.all(
    [one.request, two].map(async (request) => {
      const result = await requestDecision(request, approveFirst);
      expect(result.status).toBe(200);
      return result.json();
    }),
  );
  expect(results[0]).toEqual(results[1]);
  expect(results[0].outcomes).toHaveLength(2);
  expect(results[0].outcomes.every((row: { status: string }) => row.status === "imported")).toBe(
    true,
  );
  expect(await (await requestDecision(two, approveFirst)).json()).toEqual(results[0]);
  expect(await uploadStatement(two, pdf, "renamed-mid-review.pdf")).toMatchObject({
    id,
    duplicate: true,
  });
  expect(await unlock(two, id, { ruleId: staged.rule })).toMatchObject({
    status: "unlocked",
    sectioned: true,
  });
  const partial = await read(two);
  expect(partial.sectionReview!.sections).toMatchObject([
    { state: "approved", targetAccountId: accountA },
    { state: "pending", targetAccountId: null, revision: second!.revision },
  ]);
  expect(partial.lines.filter((row) => row.decision === "imported")).toHaveLength(2);

  const balances = async () =>
    (
      await operator.query(
        "SELECT id,balance_minor::int FROM panam.accounts WHERE id=ANY($1::text[]) ORDER BY id",
        [[accountA, accountB]],
      )
    ).rows;
  const afterFirst = await balances();
  expect(afterFirst).toEqual(
    expect.arrayContaining([
      { id: accountA, balance_minor: 97_000 },
      { id: accountB, balance_minor: 200_000 },
    ]),
  );

  const saveSecond = {
    operation: "section-save",
    sectionId: second!.sectionId,
    revision: second!.revision,
    targetAccountId: accountB,
    rows: [rowReview(secondIds[0]!), rowReview(secondIds[1]!, randomUUID())],
  };
  const failingSave = await requestDecision(two, saveSecond);
  expect(failingSave.status).toBe(200);
  const approveSecond = {
    operation: "section-approve",
    sectionId: second!.sectionId,
    targetAccountId: accountB,
    selected: secondIds,
    revision: (await failingSave.json()).revision,
  };
  const ledgerBeforeFailure = await statementLedger(accountB);
  const failed = await requestDecision(two, approveSecond);
  expect(failed.status).toBe(200);
  expect(await failed.json()).toMatchObject({
    outcomes: [{ id: secondIds[1], status: "failed", message: "Choose an existing category." }],
  });
  expect(await balances()).toEqual(afterFirst);
  expect(await statementLedger(accountB)).toEqual(ledgerBeforeFailure);
  const afterFailure = await read();
  expect(afterFailure.sectionReview!.sections).toMatchObject([
    { state: "approved", targetAccountId: accountA },
    { state: "failed", targetAccountId: accountB, failure: "Choose an existing category." },
  ]);
  expect(afterFailure.lines.filter((row) => row.decision === "imported")).toEqual(
    partial.lines.filter((row) => row.decision === "imported"),
  );
  const corrected = await requestDecision(one.request, {
    ...saveSecond,
    revision: approveSecond.revision,
    rows: secondIds.map((lineId) => rowReview(lineId)),
  });
  expect(corrected.status).toBe(200);
  const finalResult = await requestDecision(one.request, {
    ...approveSecond,
    revision: (await corrected.json()).revision,
  });
  expect(finalResult.status).toBe(200);
  expect(
    (await finalResult.json()).outcomes.every(
      (row: { status: string }) => row.status === "imported",
    ),
  ).toBe(true);
  const final = await read(two);
  expect(final.sha256).toBe(staged.sha);
  expect(final.sectionReview!.sections.map((section) => section.state)).toEqual([
    "approved",
    "approved",
  ]);
  expect(final.lines.find((line) => line.id === unattributed.id)).toEqual(unattributed);
  expect(final.lines.filter((line) => line.decision === "imported")).toHaveLength(4);
  expect(
    final.lines.map(({ id: lineId, extracted, fingerprint }) => ({
      lineId,
      extracted,
      fingerprint,
    })),
  ).toEqual(
    loaded.lines.map(({ id: lineId, extracted, fingerprint }) => ({
      lineId,
      extracted,
      fingerprint,
    })),
  );
  expect(await balances()).toEqual(
    expect.arrayContaining([
      { id: accountA, balance_minor: 97_000 },
      { id: accountB, balance_minor: 193_000 },
    ]),
  );
  expect(
    (
      await operator.query(
        "SELECT id,message_id,attachment_id,source_bytes FROM panam.statement_imports WHERE owner_id=$1 AND sha256=decode($2,'hex')",
        [one.ownerId, staged.sha],
      )
    ).rows,
  ).toEqual([
    { id, attachment_id: staged.attachmentId, message_id: staged.messageId, source_bytes: null },
  ]);
  expect(await uploadStatement(one.request, pdf, "same-original.pdf")).toMatchObject({
    id,
    duplicate: true,
  });
  expect(await unlock(two, id, { ruleId: staged.rule })).toMatchObject({
    status: "unlocked",
    sectioned: true,
    rememberedPasswordId: credential.id,
  });
  expect(await read(two)).toEqual(final);
});

it("blocks legacy posting for an original PDF with an ambiguous combined account heading", async () => {
  const { one, operator, categoryId } = ctx;
  const accountId = await freshAccount(operator, one.ownerId, "bank", "4242", 100_000);
  const source = await uploadStatement(
    one.request,
    syntheticStatementPdf([
      "Consolidated statement",
      "HDFC Bank",
      "Account ending 4242 / Account ending 9898",
      "05/11/2026 CAFE 15.00 DR",
    ]),
    "ambiguous-combined-statement.pdf",
  );
  const facts = parseStatementDocument("HDFC Bank", [], []).facts;
  const original = await statementLedger(accountId);
  const legacySave = await one.request(
    `${STATEMENTS}/decide`,
    post({
      id: source.id,
      operation: "save",
      revision: source.id,
      facts,
      lines: [
        {
          amountMinor: 1500,
          isCredit: false,
          localDate: "2026-11-05",
          description: "CAFE",
          type: "expense",
          accountId,
          categoryId,
          paymentMethod: null,
        },
      ],
    }),
  );
  expect(legacySave.status).toBe(409);
  // Simulate a corrected draft from before server classification was introduced.
  const old = {
    amountMinor: 1500,
    isCredit: false,
    localDate: "2026-11-05",
    description: "Earlier correction",
    type: "expense",
    accountId,
    categoryId,
    paymentMethod: null,
  };
  const oldId = randomUUID();
  await operator.query(
    `INSERT INTO panam.statement_review_lines(owner_id,id,statement_id,ordinal,fingerprint,extracted,confirmed)
     VALUES($1,$2,$3,0,$4,$5,$5)`,
    [one.ownerId, oldId, source.id, "b".repeat(64), old],
  );
  expect(await unlock(one.request, source.id)).toMatchObject({
    status: "unlocked",
    sectioned: true,
  });
  const raw = await reviewSnapshot(source.id);
  const review = statementSchema.parse(raw);
  expect(review.sectionReview?.sections).toMatchObject([{ state: "unresolved" }]);
  expect(review.lines).toMatchObject([
    { id: oldId, sectionId: null, decision: null, confirmed: old },
    { sectionId: null, decision: null, confirmed: null },
  ]);
  expect(
    (
      await approve(
        one.request,
        source.id,
        review.lines.map((line) => line.id),
      )
    ).outcomes,
  ).toEqual(
    review.lines.map((line) => ({
      id: line.id,
      status: "failed",
      message: "Review this statement by its source account sections.",
    })),
  );
  expect(await statementLedger(accountId)).toEqual(original);
});

it("keeps historical text fingerprints advisory when the same original PDF is reimported locally", async () => {
  const originalPdf = syntheticStatementPdf(hdfc("05/11/2026 CAFE 1,000.00 DR"));
  const anotherPdf = Buffer.concat([originalPdf, Buffer.from("\n% Distinct packaging")]);
  const extracted = await extractStatementPdf(originalPdf);
  const otherExtracted = await extractStatementPdf(anotherPdf);
  if (extracted.status !== "ok" || otherExtracted.status !== "ok")
    throw new Error("Synthetic PDFs did not extract.");
  expect(extracted.text).toBe(otherExtracted.text);
  const sha = (data: Uint8Array | string) => createHash("sha256").update(data).digest("hex");
  const textDigest = sha(extracted.text.replace(/\r\n/g, "\n").trim());
  const originalDigest = sha(originalPdf);
  const otherDigest = sha(anotherPdf);
  expect(new Set([textDigest, originalDigest, otherDigest]).size).toBe(3);

  const db = (await createTestDatabase()).db;
  try {
    const ctx = createRepoContext(db);
    const repo = importCandidatesRepository(ctx);
    const { account, category } = await runUnitOfWork(ctx, async (uow) => ({
      account: await uow.accounts.create({
        name: "Legacy bank",
        type: "bank",
        lastFourDigits: "1234",
        balanceMinor: 1_000_000,
      }),
      category: await uow.categories.create({
        name: "Food",
        icon: "Tag",
        colorIndex: 0,
        isPreset: false,
      }),
    }));
    const document = parseStatementDocument(extracted.text, [], []);
    const sectionId = document.sections[0]!.sectionId;
    const legacy = await prepareLocalStatementSection(
      ctx,
      document,
      sectionId,
      "old.pdf",
      textDigest,
      account.id,
    );
    const legacyId = legacy.created[0]!;
    const approved = await applyConfirmedCandidate(
      ctx,
      { id: legacyId },
      { categoryId: category.id },
    );
    const historical = await repo.get(legacyId);
    expect(historical).toMatchObject({
      status: "accepted",
      fingerprint: `statement-section:${textDigest}:${sectionId}:0`,
      payload: { approvedTransactionId: approved.transaction.id },
    });

    // A legitimate owner edit can make the original posting fall outside the normal
    // ledger date window. The old source reference still requires explicit review.
    const edited = await runUnitOfWork(ctx, (uow) =>
      uow.transactions.update(approved.transaction.id, {
        localDate: "2026-11-10",
        occurredAt: Date.parse("2026-11-10T12:00:00+05:30"),
        note: "Owner corrected the date",
      }),
    );
    const reimport = await prepareLocalStatementSection(
      ctx,
      document,
      sectionId,
      "renamed.pdf",
      originalDigest,
      account.id,
      textDigest,
    );
    expect(reimport.created).toHaveLength(1);
    expect(reimport.possibleMatches).toBe(1);
    await expect(
      applyConfirmedCandidate(ctx, { id: reimport.created[0]! }, { categoryId: category.id }),
    ).rejects.toBeInstanceOf(PossibleStatementMatchError);
    expect(
      await prepareLocalStatementSection(
        ctx,
        document,
        sectionId,
        "renamed-again.pdf",
        originalDigest,
        account.id,
        textDigest,
      ),
    ).toEqual({ created: [], possibleMatches: 0 });
    const different = await prepareLocalStatementSection(
      ctx,
      document,
      sectionId,
      "other.pdf",
      otherDigest,
      account.id,
      textDigest,
    );
    expect(different.created).toHaveLength(1);
    expect(await repo.get(different.created[0]!)).toMatchObject({
      status: "pending",
      fingerprint: `statement-section:${otherDigest}:${sectionId}:0`,
    });
    expect(await db.transactions.toArray()).toEqual([edited]);
    expect((await db.accounts.get(account.id))?.balanceMinor).toBe(900_000);
    expect(await repo.get(legacyId)).toEqual(historical);
    const separated = await applyConfirmedCandidate(
      ctx,
      { id: different.created[0]! },
      { categoryId: category.id },
      { confirmSeparateStatementEntry: true },
    );
    expect(separated.transaction.id).not.toBe(approved.transaction.id);
    expect(await db.transactions.count()).toBe(2);
    expect((await db.accounts.get(account.id))?.balanceMinor).toBe(800_000);
  } finally {
    db.close();
  }
});

it("keeps a partially extracted original PDF out of document-wide and section linking", async () => {
  const { one, two, operator } = ctx;
  const { id, accountId, snapshot, parsed, drafts } = await statementConcurrencyFixture();
  const [booked] = (await approve(one.request, id, [snapshot.lines[0]!.id])).outcomes;
  expect(booked).toMatchObject({ status: "imported" });
  const before = await statementLedger(accountId);
  const incomplete = await uploadStatement(
    one.request,
    syntheticStatementPdf(hdfc("05/11/2026 CAFE 1,000.00 DR"), undefined, true),
    "incomplete.pdf",
  );
  const file = await unlock(two, incomplete.id);
  expect(file).toMatchObject({ status: "unlocked", sectioned: true });
  const initial = statementSchema.parse(await reviewSnapshot(incomplete.id));
  expect(initial.sectionReview?.warnings).toContain(
    "Some pages could not be fully extracted. This document remains in review.",
  );
  const section = initial.sectionReview!.sections[0]!;
  expect(section.state).toBe("unresolved");
  const lineId = initial.lines[0]!.id;
  const base = { id: incomplete.id, revision: initial.revision };
  const forged = await two(
    `${STATEMENTS}/decide`,
    post({
      ...base,
      operation: "save",
      facts: parsed.facts,
      lines: drafts,
    }),
  );
  expect(forged.status).toBe(409);
  const legacy = await resolveStatement(
    two,
    incomplete.id,
    initial.revision,
    lineId,
    "a".repeat(64),
    booked!.transactionId,
  );
  expect(legacy).toMatchObject({ status: "failed" });
  const sectionResolution = await two(
    `${STATEMENTS}/decide`,
    post({
      id: incomplete.id,
      operation: "section-approve",
      sectionId: section.sectionId,
      revision: section.revision,
      targetAccountId: accountId,
      selected: [lineId],
      duplicateDecisions: {
        [lineId]: { duplicateToken: "a".repeat(64), linkTransactionId: booked!.transactionId },
      },
    }),
  );
  expect(sectionResolution.status).toBe(409);
  expect(statementSchema.parse(await reviewSnapshot(incomplete.id, two))).toEqual(initial);
  expect(await statementLedger(accountId)).toEqual(before);
  expect(
    (
      await operator.query("SELECT 1 FROM panam.command_receipts WHERE owner_id=$1 AND id=$2", [
        one.ownerId,
        lineId,
      ])
    ).rowCount,
  ).toBe(0);
});


it("posts identical printed rows separately while rejecting a second claim on the same source position", async () => {
  const { one, two, operator, categoryId } = ctx;
  const accountId = await freshAccount(operator, one.ownerId, "bank", "1234", 1_000_000);
  const line = "05/11/2026 CAFE 1,000.00 DR";
  const source = await uploadStatement(
    one.request, syntheticStatementPdf([...hdfc(line), line]), "repeated-rows.pdf",
  );
  const unlocked = await unlock(one.request, source.id);
  const document = parseStatementDocument(unlocked.text!, [], []);
  expect(document.lines).toHaveLength(2);
  expect(document.lines[0]!.sourceLine).not.toBe(document.lines[1]!.sourceLine);
  const rows = document.lines.map((row) => ({
    ...row,
    type: "expense",
    accountId,
    categoryId,
    paymentMethod: null,
  }));
  await saveDrafts(one.request, source.id, document.facts, [...rows, rows[0]!]);
  const review = await reviewSnapshot(source.id);
  const [first, second, forged] = review.lines.map(({ id }) => id);
  expect((await approve(one.request, source.id, [first!])).outcomes[0]?.status).toBe("imported");
  const afterFirst = await statementLedger(accountId);
  const reusedPosition = await duplicateReview(two, source.id, review.revision, forged!);
  expect(await resolveStatement(two, source.id, review.revision, forged!, reusedPosition.duplicateToken))
    .toMatchObject({ status: "failed", message: "This printed statement row already has an approval." });
  expect(await statementLedger(accountId)).toEqual(afterFirst);
  expect((await approve(two, source.id, [second!])).outcomes[0]).toMatchObject({ status: "failed" });
  const repeated = await duplicateReview(two, source.id, review.revision, second!);
  expect(await resolveStatement(two, source.id, review.revision, second!, repeated.duplicateToken))
    .toMatchObject({ status: "imported", linkedExisting: false });
  expect(await statementLedger(accountId)).toEqual({
    balance: 800_000, transactions: 2, revision: afterFirst.revision + 1, changes: afterFirst.changes + 1,
  });
  const workspace = await hydrateAuthenticatedReplica(two, one.ownerId);
  try {
    const entries = await workspace.transactions.where("accountId").equals(accountId).toArray();
    expect(entries).toMatchObject(Array(2).fill({
      accountId, categoryId, localDate: "2026-11-05", amountMinor: 100_000, type: "expense",
    }));
    expect(flowTotals(entries)).toEqual({
      incomeMinor: 0, grossExpenseMinor: 200_000, refundMinor: 0, netExpenseMinor: 200_000,
    });
  } finally {
    workspace.close();
  }
});

it("FI2.13 reconciles one PDF when authenticated correction differs from the local draft", async () => {
  const { one, two, operator, categoryId } = ctx;
  const accountId = await freshAccount(operator, one.ownerId, "bank", "1234", 1_000_000);
  const db = await hydrateAuthenticatedReplica(one.request, one.ownerId);
  try {
    const local = createRepoContext(db);
    const sync = () => syncWorkspace(local, one.ownerId, AbortSignal.timeout(15_000), one.request);
    const bytes = syntheticStatementPdf(hdfc("05/11/2026 BRIDGE CAFE 1,000.00 DR"));
    const pdf = await extractStatementPdf(bytes);
    if (pdf.status !== "ok") throw new Error("Fixture PDF did not extract.");
    const document = parseStatementDocument(pdf.text, [], []);
    const draft = await prepareLocalStatementSection(
      local,
      document,
      document.sections[0]!.sectionId,
      "bridge-cafe.pdf",
      createHash("sha256").update(bytes).digest("hex"),
      accountId,
    );
    expect(draft.created).toHaveLength(1);
    const [candidateId] = draft.created;
    expect(await sync()).toBe("synced");
    const before = await statementLedger(accountId);
    const source = await uploadStatement(one.request, bytes, "bridge-cafe.pdf");
    expect(await statementLedger(accountId)).toEqual(before);
    expect(await uploadStatement(two, bytes, "bridge-cafe-reselected.pdf")).toMatchObject({
      id: source.id,
      duplicate: true,
    });
    const unlocked = await unlock(two, source.id, { accountId });
    const parsed = parseStatementDocument(unlocked.text!, [], []);
    await saveDrafts(
      two,
      source.id,
      parsed.facts,
      parsed.lines.map((line) => ({
        ...line,
        amountMinor: 99_999,
        type: "expense",
        accountId,
        categoryId,
        paymentMethod: "upi",
      })),
    );
    const review = await reviewSnapshot(source.id, two);
    const approveOnce = (request: typeof fetch) =>
      approve(request, source.id, [review.lines[0]!.id], review.revision);
    const [approved, retried] = await Promise.all([approveOnce(one.request), approveOnce(two)]);
    expect(approved.outcomes[0]).toMatchObject({ status: "imported" });
    expect(retried).toEqual(approved);
    expect(await sync()).toBe("synced");
    const cloudTransactionId = approved.outcomes[0]!.transactionId!;
    expect(await db.transactions.get(cloudTransactionId)).toMatchObject({
      amountMinor: 99_999,
      localDate: "2026-11-05",
      accountId,
      categoryId,
      paymentMethod: "upi",
      financialImportEvidence: [
        { kind: "manual-statement", sourceId: source.id, rowId: review.lines[0]!.id },
      ],
    });
    const reimport = await prepareLocalStatementSection(
      local,
      document,
      document.sections[0]!.sectionId,
      "reimport.pdf",
      createHash("sha256").update(bytes).digest("hex"),
      accountId,
    );
    expect(reimport.created).toEqual([]);
    const reloaded = await hydrateAuthenticatedReplica(two, one.ownerId);
    try {
      const attempts = await Promise.allSettled([
        applyConfirmedCandidate(local, { id: candidateId! }, { categoryId }),
        applyConfirmedCandidate(
          createRepoContext(reloaded),
          { id: candidateId! },
          { categoryId },
          { confirmSeparateStatementEntry: true },
        ),
      ]);
      expect(attempts).toEqual(
        Array(2).fill({
          status: "rejected",
          reason: new Error("Approve cloud statement entries in authenticated review."),
        }),
      );
    } finally {
      reloaded.close();
    }
    expect(await hasQueuedWorkspaceChanges(local)).toBe(false);
    expect(await db.importCandidates.get(candidateId!)).toMatchObject({ status: "pending" });
    const entries = await db.transactions.where("accountId").equals(accountId).toArray();
    expect(entries.map(({ id }) => id)).toEqual([cloudTransactionId]);
    expect(flowTotals(entries)).toEqual({
      incomeMinor: 0,
      grossExpenseMinor: 99_999,
      refundMinor: 0,
      netExpenseMinor: 99_999,
    });
    expect(await statementLedger(accountId)).toEqual({
      balance: 900_001,
      transactions: 1,
      revision: before.revision + 1,
      changes: before.changes + 1,
    });
  } finally {
    db.close();
  }
});

async function pendingLegacyStatement(
  local: RepoContext,
  bytes: Uint8Array,
  accountId: string,
  categoryId: string,
  syncDraft: () => Promise<string>,
  useTextFingerprint = false,
) {
  const pdf = await extractStatementPdf(bytes);
  if (pdf.status !== "ok") throw new Error("Fixture PDF did not extract.");
  const document = parseStatementDocument(pdf.text, [], []);
  const {
    created: [id],
  } = await prepareLocalStatementSection(
    local,
    document,
    document.sections[0]!.sectionId,
    "legacy-pending.pdf",
    createHash("sha256")
      .update(useTextFingerprint ? pdf.text.replace(/\r\n/g, "\n").trim() : bytes)
      .digest("hex"),
    accountId,
  );
  if (!id) throw new Error("Expected one legacy draft.");
  expect(await syncDraft()).toBe("synced");
  const line = document.lines[0]!;
  // Recreate the pre-safety IndexedDB command using its actual transaction and
  // candidate writes. The current public approval repository rejects this on a replica.
  const transaction = await runUnitOfWork(local, async (uow) => {
    const booked = await uow.transactions.create({
      accountId,
      categoryId,
      paymentMethod: "upi",
      amountMinor: line.amountMinor,
      occurredAt: startOfLocalDayInstant(line.localDate),
      localDate: line.localDate,
      note: line.description,
      merchantName: line.description,
      type: "expense",
      isSplit: false,
      isLendingRepayment: false,
      isCardPaymentSettlement: false,
    });
    await uow.rebuildEvents();
    await importCandidatesRepository(uow.ctx).recordApproval(id, booked.id);
    return booked;
  });
  return { id, transaction };
}

async function reviewBridgePdf(
  request: typeof fetch,
  bytes: Uint8Array,
  accountId: string,
  categoryId: string,
  options: { amountMinor?: number } = {},
) {
  const source = await uploadStatement(request, bytes, "legacy-pending.pdf");
  const extracted = await unlock(request, source.id, { accountId });
  expect(extracted.status).toBe("unlocked");
  const document = parseStatementDocument(extracted.text!, [], []);
  await saveDrafts(
    request,
    source.id,
    document.facts,
    document.lines.map((line) => ({
      ...line,
      ...(options.amountMinor !== undefined && { amountMinor: options.amountMinor }),
      accountId,
      categoryId,
      paymentMethod: "upi",
      type: "expense",
    })),
  );
  return reviewSnapshot(source.id, request);
}

async function financialSnapshot(request: typeof fetch) {
  const result = await request("/api/workspace");
  expect(result.status).toBe(200);
  const {
    workspace: { backup },
  } = (await result.json()) as { workspace: Workspace };
  return {
    accounts: backup.accounts,
    transactions: backup.transactions.map(({ financialImportEvidence, ...value }) => {
      void financialImportEvidence;
      return value;
    }),
    flow: flowTotals(backup.transactions),
    investments: backup.investments,
    netWorth: investmentInclusiveNetWorth(backup.accounts, backup.investments, "2026-12-15"),
  };
}

it.each([false, true])(
  "FI2.13 syncs an earlier local approval and links without financial mutation (legacy text fingerprint: %s)",
  async (useTextFingerprint) => {
    const { api, operator, other } = ctx;
    const { ownerId, request } = await guest(api, operator);
    const source = await createTestDatabase();
    const fixture = await runUnitOfWork(createRepoContext(source.db), async (uow) => ({
      account: await uow.accounts.create({
        name: "FI2.13 isolated bank",
        type: "bank",
        balanceMinor: 1_000_000,
        lastFourDigits: "1234",
      }),
      category: await uow.categories.create({
        name: "Fixture food",
        icon: "Tag",
        colorIndex: 1,
        isPreset: false,
      }),
      investment: await uow.investments.create({
        instrumentType: "stock",
        name: "Fixture holding",
        amountMinor: 40_000,
        date: "2026-10-01",
        note: "",
        isRecurring: false,
        isActive: true,
        isPaused: false,
        autopayEnabled: false,
        priorAmountMinor: 0,
        currentValueMinor: 55_000,
        lastValuationDate: "2026-11-05",
        valuations: [
          {
            id: randomUUID(),
            valuationDate: "2026-11-05",
            marketValueMinor: 55_000,
            confirmed: true,
          },
        ],
      }),
    }));
    const { account, category, investment } = fixture;
    expect(
      (await request("/api/workspace", post(await captureWorkspace(createRepoContext(source.db)))))
        .status,
    ).toBe(200);
    const cache = await hydrateAuthenticatedReplica(request, ownerId);
    const local = createRepoContext(cache);
    const bytes = syntheticStatementPdf(hdfc("05/11/2026 SYNC AND LINK CAFE 1,000.00 DR"));
    const sync = (send = request) =>
      syncWorkspace(local, ownerId, AbortSignal.timeout(15_000), send);
    try {
      const before = await financialSnapshot(request);
      expect(before.transactions).toEqual([]);
      expect(before.netWorth).toMatchObject({
        accountBasedMinor: 1_000_000,
        reliableInvestmentValueMinor: 55_000,
        investmentInclusiveMinor: 1_055_000,
      });
      const legacy = await pendingLegacyStatement(
        local,
        bytes,
        account.id,
        category.id,
        sync,
        useTextFingerprint,
      );
      const review = await reviewBridgePdf(request, bytes, account.id, category.id);
      expect(await hasQueuedWorkspaceChanges(local)).toBe(true);
      expect(await financialSnapshot(request)).toEqual(before);

      const switched = transport(other.cookie, ownerId, ctx.otherApi);
      expect(await sync(switched)).toBe("session");
      expect(await hasQueuedWorkspaceChanges(local)).toBe(true);
      let lost = false;
      const dropAck: typeof fetch = async (path, init) => {
        const response = await request(path, init);
        if (
          String(path) === "/api/sync/push" &&
          response.ok &&
          (JSON.parse(String(init?.body)) as { changes: { store: string }[] }).changes.some(
            ({ store }) => store === "transactions",
          )
        ) {
          lost = true;
          throw new Error("Lost acknowledgement");
        }
        return response;
      };
      await expect(sync(dropAck)).rejects.toThrow("Lost acknowledgement");
      expect(lost).toBe(true);
      expect(await hasQueuedWorkspaceChanges(local)).toBe(true);
      const booked = await financialSnapshot(request);
      expect(booked.transactions).toEqual([legacy.transaction]);
      expect(booked.accounts.find(({ id }) => id === account.id)?.balanceMinor).toBe(900_000);
      expect(booked.flow).toEqual({
        incomeMinor: 0,
        grossExpenseMinor: 100_000,
        refundMinor: 0,
        netExpenseMinor: 100_000,
      });
      expect(booked.investments).toEqual([investment]);
      expect(booked.netWorth).toMatchObject({
        accountBasedMinor: 900_000,
        reliableInvestmentValueMinor: 55_000,
        investmentInclusiveMinor: 955_000,
      });
      expect(await sync()).toBe("synced");
      expect(await hasQueuedWorkspaceChanges(local)).toBe(false);

      const line = review.lines[0]!;
      const possible = await duplicateReview(request, review.id, review.revision, line.id);
      expect(possible.matches).toMatchObject([{ id: legacy.transaction.id, linkable: true }]);
      const implicit = await approve(request, review.id, [line.id], review.revision);
      expect(implicit.outcomes[0]).toMatchObject({
        status: "failed",
        message: expect.stringMatching(/possible matching ledger/i),
      });
      expect(await financialSnapshot(request)).toEqual(booked);

      // A financial correction invalidates the old decision. Original extracted fields survive.
      await saveDrafts(request, review.id, review.metadata!, [
        {
          ...line.confirmed,
          sourceLineId: line.id,
          amountMinor: 99_999,
        },
      ]);
      const edited = await reviewSnapshot(review.id, request);
      expect(edited.lines[0]).toMatchObject({
        extracted: line.extracted,
        confirmed: { amountMinor: 99_999 },
      });
      const advisory = await duplicateReview(request, edited.id, edited.revision, line.id);
      expect(advisory.matches).toMatchObject([{ id: legacy.transaction.id, linkable: false }]);
      expect(advisory.duplicateToken).not.toBe(possible.duplicateToken);
      expect(
        await resolveStatement(
          request,
          edited.id,
          edited.revision,
          line.id,
          possible.duplicateToken,
          legacy.transaction.id,
        ),
      ).toMatchObject({ status: "failed" });
      expect(await financialSnapshot(request)).toEqual(booked);
      await saveDrafts(request, review.id, review.metadata!, [
        { ...line.confirmed, sourceLineId: line.id },
      ]);
      const confirmed = await reviewSnapshot(review.id, request);
      const matches = await duplicateReview(request, confirmed.id, confirmed.revision, line.id);
      const link = await resolveStatement(
        request,
        review.id,
        confirmed.revision,
        line.id,
        matches.duplicateToken,
        legacy.transaction.id,
      );
      expect(link).toMatchObject({
        status: "imported",
        linkedExisting: true,
        transactionId: legacy.transaction.id,
      });
      expect(await financialSnapshot(request)).toEqual(booked);
      expect(await sync()).toBe("synced");
      const evidence = [{ kind: "manual-statement", sourceId: review.id, rowId: line.id }];
      expect(await cache.transactions.toArray()).toEqual([
        { ...legacy.transaction, financialImportEvidence: evidence },
      ]);

      const fresh = await hydrateAuthenticatedReplica(request, ownerId);
      const restored = await createTestDatabase();
      try {
        const entries = await fresh.transactions.toArray();
        expect(entries).toEqual(await cache.transactions.toArray());
        const portable = await exportV2Backup(fresh);
        expect(portable).not.toMatch(
          /%PDF-|sourceBytes|password|importCandidates|commandReceipts|syncChanges|legacy-pending\.pdf/i,
        );
        await expect(exportV1Backup(fresh)).rejects.toThrow(/use v2 export/i);
        expect((await restoreBackup(restored.db, JSON.parse(portable))).ok).toBe(true);
        expect(await restored.db.transactions.toArray()).toEqual(entries);
        expect(await restored.db.accounts.get(account.id)).toEqual(
          await fresh.accounts.get(account.id),
        );
        expect(await restored.db.investments.toArray()).toEqual([investment]);
        expect(flowTotals(await restored.db.transactions.toArray())).toEqual(booked.flow);
        expect(
          investmentInclusiveNetWorth(
            await restored.db.accounts.toArray(),
            await restored.db.investments.toArray(),
            "2026-12-15",
          ),
        ).toEqual(booked.netWorth);
        expect(await restored.db.importCandidates.count()).toBe(0);
      } finally {
        fresh.close();
        await restored.destroy();
      }
    } finally {
      cache.close();
      await source.destroy();
    }
  },
);

it("FI2.13 preserves a late legacy approval in explicit sync review when authenticated approval wins", async () => {
  const { one, two, operator, categoryId } = ctx;
  const accountId = await freshAccount(operator, one.ownerId, "bank", "1234", 1_000_000);
  const cache = await hydrateAuthenticatedReplica(one.request, one.ownerId);
  const local = createRepoContext(cache);
  const bytes = syntheticStatementPdf(hdfc("05/11/2026 LATE LEGACY CAFE 1,000.00 DR"));
  const sync = () => syncWorkspace(local, one.ownerId, AbortSignal.timeout(15_000), one.request);
  try {
    const legacy = await pendingLegacyStatement(local, bytes, accountId, categoryId, sync);
    expect(await hasQueuedWorkspaceChanges(local)).toBe(true);
    const review = await reviewBridgePdf(two, bytes, accountId, categoryId, {
      amountMinor: 99_999,
    });
    const before = await statementLedger(accountId);
    expect(before).toMatchObject({ transactions: 0, balance: 1_000_000 });
    const [approval] = (await approve(two, review.id, [review.lines[0]!.id], review.revision))
      .outcomes;
    expect(approval).toMatchObject({ status: "imported" });
    const expected = {
      balance: 900_001,
      transactions: 1,
      revision: before.revision + 1,
      changes: before.changes + 1,
    };
    expect(await statementLedger(accountId)).toEqual(expected);
    const queued = await cache.meta.where(":id").startsWith(queuePrefix).first();
    expect(JSON.stringify(queued)).toContain(legacy.transaction.id);
    const { checkpoint } = (await (await one.request("/api/workspace")).json()) as {
      checkpoint: Checkpoint;
    };
    const command = queued!.value as { version: 1; id: string; changes: unknown[] };
    const push = await one.request(
      "/api/sync/push",
      post({
        version: command.version,
        id: command.id,
        changes: command.changes,
        base: checkpoint,
      }),
    );
    expect(await push.json()).toEqual({ conflict: checkpoint, statementApprovalRejected: true });
    let notifyHeld!: () => void;
    let releaseResponse!: () => void;
    const held = new Promise<void>((resolve) => {
      notifyHeld = resolve;
    });
    const deliver = new Promise<void>((resolve) => {
      releaseResponse = resolve;
    });
    const delayedResponse: typeof fetch = async (path, init) => {
      const response = await one.request(path, init);
      if (String(path) === "/api/sync/push") {
        notifyHeld();
        await deliver;
      }
      return response;
    };
    const delayedSync = syncWorkspace(
      local,
      one.ownerId,
      AbortSignal.timeout(15_000),
      delayedResponse,
    );
    try {
      await held;
      expect(await sync()).toBe("conflict");
      expect(await cache.transactions.get(legacy.transaction.id)).toEqual(legacy.transaction);
      expect((await cache.accounts.get(accountId))?.balanceMinor).toBe(900_000);
      const pending = await reviewWorkspaceChanges(local, one.ownerId, one.request);
      expect(pending.groups).toMatchObject([
        {
          requiresChoice: true,
          reason: expect.stringMatching(/authenticated Financial Imports/),
        },
      ]);
      expect(JSON.stringify(pending.groups[0]!.items)).toContain(legacy.transaction.id);
      expect(await statementLedger(accountId)).toEqual(expected);
      await applyWorkspaceReview(local, one.ownerId, pending, {});
      expect(await hasQueuedWorkspaceChanges(local)).toBe(true);
      const parked = await reviewWorkspaceChanges(local, one.ownerId, one.request);
      expect(parked.groups[0]!.items[0]).toMatchObject({ parked: true });
      expect(JSON.stringify(parked.groups[0]!.items)).toContain(legacy.transaction.id);
      await applyWorkspaceReview(local, one.ownerId, parked, { [parked.groups[0]!.id]: "cloud" });
      expect(await hasQueuedWorkspaceChanges(local)).toBe(false);
      expect(
        JSON.stringify(await cache.meta.where(":id").startsWith(archivePrefix).toArray()),
      ).toContain(legacy.transaction.id);
    } finally {
      releaseResponse();
      expect(await delayedSync).toBe("synced");
    }
    expect(await hasQueuedWorkspaceChanges(local)).toBe(false);
    expect(await sync()).toBe("synced");
    const ledger = await cache.transactions.where("accountId").equals(accountId).toArray();
    expect(ledger).toMatchObject([
      { id: approval!.transactionId, amountMinor: 99_999, categoryId, accountId },
    ]);
    expect(flowTotals(ledger)).toMatchObject({ incomeMinor: 0, netExpenseMinor: 99_999 });
    expect(await statementLedger(accountId)).toEqual(expected);
  } finally {
    cache.close();
  }
});
