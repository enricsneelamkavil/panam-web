/**
 * B4.3a real-PostgreSQL integration for investment import approval paths.
 * Isolated disposable cluster (`panam_b1_b41`, migrations incl. 012, scoped roles).
 */
import "fake-indexeddb/auto";
import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";

import { restoreBackup } from "../src/data/backup/restore";
import { exportV2Backup } from "../src/data/backup/v2";
import { exportV1Backup } from "../src/data/backup/v1-export";
import { changeSchema, pullSchema } from "../src/data/cloud/sync";
import type { workspaceService } from "./workspace";
import { recordInvestmentDistribution } from "../src/data/investment-distributions";
import { updateInvestmentPreservingPaid } from "../src/data/repositories/investment-commands";
import { recordInvestmentDisposal } from "../src/data/repositories/investment-disposals";
import { recordInvestmentPurchase } from "../src/data/repositories/investment-purchases";
import { PanamDatabase } from "../src/data/db/schema";
import { flowTotals, netWorthBreakdown } from "../src/domain/services/aggregation";
import { investmentInclusiveNetWorth } from "../src/domain/services/investment-net-worth";
import { valuationConflictState } from "../src/domain/services/investment-valuation";
import { investedValueMinor, investmentReturns } from "../src/domain/services/investment";
import { acquisitionCostMinor } from "../src/domain/services/investment-lots";
import { investmentPosition, previewInvestmentTransfer } from "../src/domain/services/investment-disposals";
import { startOfLocalDayInstant } from "../src/domain/dates";
import type { InvestmentApproval, InvestmentImportView } from "../src/lib/investment-review";
import { captureWorkspace, hydrateWorkspace, cloudWorkspaceName } from "../src/data/repositories/cloud-workspace";
import { createRepoContext } from "../src/data/repositories/run";
import { syncWorkspace } from "../src/data/repositories/workspace-sync";
import { accountMappingsRepository, paymentMappingsRepository } from "../src/data/repositories/account-mappings";
import { investmentsRepository } from "../src/data/repositories/investments";
import { runUnitOfWork } from "../src/data/repositories/unit-of-work";
import { createTestDatabase } from "../src/data/testing/harness";
import { extractInvestmentDocument } from "../src/domain/import/investmentDocument";
import type { Investment } from "../src/domain/models/entities";
import { pool } from "./db";
import { backendEnvironment } from "./env";
import { createApi } from "./index";

const origin = "https://panam-b43.invalid";
const syntheticKey = Buffer.alloc(32, 43).toString("base64url");
const INV = "/api/financial-imports/investments";

const passwordPadding = Buffer.from(
  "28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a",
  "hex",
);
function rc4(bytes: Buffer, key: Buffer) {
  const state = Array.from({ length: 256 }, (_, i) => i);
  for (let i = 0, j = 0; i < 256; i += 1) {
    j = (j + state[i]! + key[i % key.length]!) & 255;
    [state[i], state[j]] = [state[j]!, state[i]!];
  }
  const out = Buffer.alloc(bytes.length);
  for (let i = 0, j = 0, n = 0; n < bytes.length; n += 1) {
    i = (i + 1) & 255;
    j = (j + state[i]!) & 255;
    [state[i], state[j]] = [state[j]!, state[i]!];
    out[n] = bytes[n]! ^ state[(state[i]! + state[j]!) & 255]!;
  }
  return out;
}
function esc(t: string) {
  return t.replace(/([\\()])/g, "\\$1");
}
function investmentPdf(lines: string[], password?: string) {
  const id = Buffer.from("00112233445566778899aabbccddeeff", "hex");
  const body = lines.map((l, i) => `${i === 0 ? "" : "0 -20 Td "}(${esc(l)}) Tj`).join(" ");
  let content = Buffer.from(`BT /F1 12 Tf 20 250 Td ${body} ET`);
  let encryption = "";
  if (password) {
    const pad = (v: string) => Buffer.concat([Buffer.from(v), passwordPadding]).subarray(0, 32);
    const ownerKey = createHash("md5").update(pad("owner-password")).digest().subarray(0, 5);
    const ownerEntry = rc4(pad(password), ownerKey);
    const perms = Buffer.from([0xfc, 0xff, 0xff, 0xff]);
    const fileKey = createHash("md5")
      .update(Buffer.concat([pad(password), ownerEntry, perms, id]))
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
    Buffer.from("<< /Type /Pages /Kids [3 0 R] /Count 1 >>"),
    Buffer.from(
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 2000 400] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
    ),
    Buffer.concat([
      Buffer.from(`<< /Length ${content.length} >>\nstream\n`),
      content,
      Buffer.from("\nendstream"),
    ]),
    Buffer.from("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"),
  ];
  let pdf = Buffer.from("%PDF-1.4\n");
  const offsets = [0];
  for (const [i, o] of objects.entries()) {
    offsets.push(pdf.length);
    pdf = Buffer.concat([pdf, Buffer.from(`${i + 1} 0 obj\n`), o, Buffer.from("\nendobj\n")]);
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
      .map((o) => `${String(o).padStart(10, "0")} 00000 n \n`)
      .join("");
  let trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R`;
  if (password) {
    table += `${String(offsets[6]).padStart(10, "0")} 00000 n \n`;
    trailer = `trailer\n<< /Size 7 /Root 1 0 R /Encrypt 6 0 R /ID [<${id.toString("hex")}><${id.toString("hex")}>]`;
  }
  pdf = Buffer.concat([pdf, Buffer.from(`${table}${trailer} >>\nstartxref\n${xref}\n%%EOF`)]);
  return new Uint8Array(pdf);
}

const CDSL_LINES = [
  "CDSL",
  "Consolidated Account Statement",
  "Account No XX1234",
  "Statement Period: 2026-10-01 to 2026-10-31",
  "Valuation Date: 2026-10-31",
  "INE009A01021 RELIANCE INDUSTRIES EQUITY quantity 10.000 market value INR 25000.00",
];

function investmentShape(id: string) {
  return {
    id,
    createdAt: 0,
    updatedAt: 0,
    deviceId: "t",
    instrumentType: "stock" as const,
    name: "RELIANCE INDUSTRIES",
    amountMinor: 100_000,
    date: "2026-01-01",
    note: "",
    isRecurring: false,
    isActive: true,
    isPaused: false,
    autopayEnabled: false,
    priorAmountMinor: 0,
  };
}

type Ctx = {
  api: ReturnType<typeof createApi>;
  otherApi: ReturnType<typeof createApi>;
  operator: ReturnType<typeof pool>;
  appPool: ReturnType<typeof pool>;
  one: { cookie: string; ownerId: string; request: typeof fetch };
  two: typeof fetch;
  other: typeof fetch;
  investmentId: string;
  transactionId: string;
  foreignInvestmentId: string;
  foreignTransactionId: string;
};
let ctx: Ctx;
const post = (b: unknown): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(b),
});
function transport(cookie = "", owner = "", target: ReturnType<typeof createApi>): typeof fetch {
  return (input, init) => {
    const h = new Headers(init?.headers);
    h.set("origin", origin);
    h.set("cookie", cookie);
    if (owner) h.set("x-panam-workspace-owner", owner);
    return target.fetch(new Request(origin + String(input), { ...init, headers: h }));
  };
}

beforeAll(async () => {
  const url = new URL(process.env.PANAM_B43_TEST_URL!);
  if (
    url.protocol !== "postgresql:" ||
    url.hostname !== "127.0.0.1" ||
    url.pathname !== "/panam_b1_b41" ||
    url.search ||
    url.hash
  )
    throw new Error("Use a disposable loopback panam_b1_b41 database.");
  const db = (u: string) => {
    const r = new URL(url);
    r.username = u;
    r.password = "";
    return r.toString();
  };
  const env = backendEnvironment({
    APP_ORIGIN: origin,
    BETTER_AUTH_URL: origin,
    BETTER_AUTH_SECRET: syntheticKey,
    GOOGLE_CLIENT_ID: "x",
    GOOGLE_CLIENT_SECRET: "x",
    GUEST_RECOVERY_HMAC_KEY: syntheticKey,
    VAULT_KEYS_JSON: JSON.stringify({ fixture: syntheticKey }),
    VAULT_ACTIVE_KEY_ID: "fixture",
    AUTH_DATABASE_URL: db("panam_b1_auth"),
    PANAM_DATABASE_URL: db("panam_b1_app"),
    VAULT_DATABASE_URL: db("panam_b1_vault"),
    AWS_REGION: "us-east-1",
    AWS_ENDPOINT_URL_S3: "http://127.0.0.1:1",
    AWS_ACCESS_KEY_ID: "s",
    AWS_SECRET_ACCESS_KEY: "s",
    PANAM_PRIVATE_BUCKET: "s",
    PANAM_GMAIL_VERIFICATION: "locked",
  });
  const api = createApi(env);
  const otherApi = createApi(env);
  const operator = pool(url.toString());
  const appPool = pool(db("panam_b1_app"));
  async function guest(target: ReturnType<typeof createApi>) {
    const r = await transport("", "", target)("/api/auth/sign-in/anonymous", { method: "POST" });
    const cookie = r.headers
      .getSetCookie()
      .find((v) => v.includes("session_token="))!
      .split(";")[0]!;
    const s = await transport(cookie, "", target)("/api/session");
    const { ownerId } = (await s.json()) as { ownerId: string };
    return { cookie, ownerId, request: transport(cookie, ownerId, target) };
  }
  const one = await guest(api);
  const sep = await guest(otherApi);
  const userOf = async (owner: string) =>
    (
      await operator.query("SELECT auth_user_id FROM panam.owner_identities WHERE owner_id=$1", [
        owner,
      ])
    ).rows[0].auth_user_id as string;
  await operator.query('UPDATE public.session SET "userId"=$1 WHERE "userId"=$2', [
    await userOf(one.ownerId),
    await userOf(sep.ownerId),
  ]);
  const two = transport(sep.cookie, one.ownerId, otherApi);
  const other = (await guest(otherApi)).request;

  const source = createRepoContext((await createTestDatabase()).db);
  const { investmentId, transactionId, accountId } = await runUnitOfWork(source, async (uow) => {
    const inv = await uow.investments.create({
      instrumentType: "stock",
      name: "RELIANCE INDUSTRIES",
      amountMinor: 100_000,
      date: "2026-01-01",
      note: "",
      isRecurring: false,
      isActive: true,
      isPaused: false,
      autopayEnabled: false,
      priorAmountMinor: 0,
      acquisition: {
        lots: [
          {
            id: "fixture-lot",
            acquiredOn: "2026-01-01",
            quantity: "1.25",
            unitPriceDecimal: "800",
            grossAmountMinor: 100_000,
            directCharges: { complete: true, items: [] },
          },
        ],
        quantityComplete: false,
        costComplete: false,
      },
    });
    const account = await uow.accounts.create({
      name: "Fixture bank",
      type: "bank",
      lastFourDigits: "4242",
      balanceMinor: 200_000,
    });
    const category = await uow.categories.create({
      name: "Fixture category",
      icon: "Tag",
      colorIndex: 0,
      isPreset: false,
    });
    const transaction = await uow.transactions.create({
      amountMinor: 4_000,
      type: "expense",
      localDate: "2026-01-01",
      occurredAt: 1_767_225_600_000,
      note: "Fixture ledger entry",
      accountId: account.id,
      categoryId: category.id,
      isSplit: false,
      isLendingRepayment: false,
      isCardPaymentSettlement: false,
    });
    await uow.investmentOccurrences.create({
      parentId: inv.id,
      dueDate: "2026-01-01",
      expectedAmountMinor: 4_000,
      actualAmountMinor: 4_000,
      contributedDate: "2026-01-01",
      isContributed: true,
      isBounced: false,
      isPaused: false,
    });
    return { investmentId: inv.id, transactionId: transaction.id, accountId: account.id };
  });
  for (const mappings of [accountMappingsRepository(source), paymentMappingsRepository(source)]) {
    expect((await mappings.confirm({
      institution: "fixture bank", accountType: "bank", lastFourDigits: "4242",
    }, accountId, Date.now())).ok).toBe(true);
  }
  const workspace = await captureWorkspace(source);
  expect((await one.request("/api/workspace", post(workspace))).status).toBe(200);
  const foreignFixture = await createTestDatabase();
  const foreignHolding = approvalHolding();
  const foreignTransactionId = await runUnitOfWork(createRepoContext(foreignFixture.db), async (uow) => {
    const account = await uow.accounts.create({ name: "Other owner bank", type: "bank", balanceMinor: 0 });
    return (await uow.transactions.create({
      type: "income", amountMinor: 870, accountId: account.id,
      localDate: "2026-04-07", occurredAt: startOfLocalDayInstant("2026-04-07"),
      note: "Other owner's booked credit", isSplit: false,
      isLendingRepayment: false, isCardPaymentSettlement: false,
    })).id;
  });
  try {
    await foreignFixture.db.investments.add(foreignHolding);
    const backup = await captureWorkspace(createRepoContext(foreignFixture.db));
    expect((await other("/api/workspace", post(backup))).status).toBe(200);
  } finally {
    await foreignFixture.destroy();
  }
  ctx = { api, otherApi, operator, appPool, one, two, other, investmentId, transactionId, foreignInvestmentId: foreignHolding.id, foreignTransactionId };
});
afterAll(async () => {
  await ctx.appPool.end();
  await ctx.operator.end();
  await ctx.api.close();
  await ctx.otherApi.close();
});

async function uploadAndUnlock(
  request: typeof fetch,
  bytes: Uint8Array,
  password?: string,
  staged?: { messageId: string; attachmentId: string },
) {
  const form = new FormData();
  if (staged) {
    form.set("messageId", staged.messageId);
    form.set("attachmentId", staged.attachmentId);
  } else {
    form.set("file", new File([new Uint8Array(bytes)], "cas.pdf", { type: "application/pdf" }));
  }
  const created = await request(`${INV}/source`, { method: "POST", body: form });
  expect(created.status).toBe(200);
  const { id } = (await created.json()) as { id: string };
  const unlocked = await request(
    `${INV}/unlock`,
    post({
      id,
      ...(password ? { password } : {}),
      accountId: null,
      ruleId: null,
      institution: "CDSL",
    }),
  );
  expect(unlocked.status).toBe(200);
  const body = (await unlocked.json()) as {
    status: string;
    text?: string;
    sourceProofs?: Record<string, string>;
  };
  return { id, unlocked: body };
}

async function investmentReview(id: string, request = ctx.one.request) {
  const response = await request(INV);
  expect(response.status).toBe(200);
  const { imports } = (await response.json()) as {
    imports: import("../src/lib/investment-review").InvestmentImportView[];
  };
  return imports.find((row) => row.id === id)!;
}

async function valuationReviewFixture() {
  const { one } = ctx;
  const documentMarker = randomUUID()
    .replaceAll("-", "")
    .replace(/\d/g, (digit) => "ghijklmnop"[Number(digit)]!);
  const { id, unlocked } = await uploadAndUnlock(
    one.request,
    investmentPdf([
      ...CDSL_LINES,
      "INE999X01019 SECOND SECURITY EQUITY quantity 5 market value INR 5000.00",
      documentMarker,
    ]),
  );
  expect(unlocked.status).toBe("unlocked");
  const { candidates, institution, valuationDate } = extractInvestmentDocument(unlocked.text!, []);
  const metadata = { institution, valuationDate };
  const extraction = { id, revision: id, metadata, candidates };
  expect((await one.request(`${INV}/extract`, post(extraction))).status).toBe(200);
  const review = await investmentReview(id);
  expect(review.lines).toHaveLength(2);
  return { id, extraction, review };
}

function valuationApproval(id: string, revision: string, selected: string[]) {
  return post({
    operation: "approve",
    id,
    revision,
    selected,
    confirmed: true,
    investmentMapping: Object.fromEntries(selected.map((lineId) => [lineId, ctx.investmentId])),
  });
}

async function valuationState() {
  const { operator, one } = ctx;
  const {
    rows: [row],
  } = await operator.query<{ revision: string; changes: number } & Record<string, unknown>>(
    `SELECT
    (SELECT sequence FROM panam.owner_sync_state WHERE owner_id=$1) AS revision,
    (SELECT count(*)::int FROM panam.sync_changes WHERE owner_id=$1) AS changes,
    (SELECT jsonb_agg(to_jsonb(a) ORDER BY id) FROM panam.accounts a WHERE owner_id=$1) AS accounts,
    (SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM panam.transactions t WHERE owner_id=$1) AS transactions,
    (SELECT jsonb_agg(to_jsonb(i) - ARRAY['current_value_minor','last_valuation_date','revision','valuations'] ORDER BY id) FROM panam.investments i WHERE owner_id=$1) AS contributions,
    (SELECT jsonb_agg(to_jsonb(o) ORDER BY id) FROM panam.investment_occurrences o WHERE owner_id=$1) AS investment_occurrences,
    (SELECT jsonb_agg(to_jsonb(r) ORDER BY id) FROM panam.recurring_occurrences r WHERE owner_id=$1) AS recurring_occurrences`,
    [one.ownerId],
  );
  return { ...row!, revision: Number(row!.revision) };
}

it.each([1, 2])(
  "rejects re-extraction and review saves after %i applications and preserves financial links",
  async (count) => {
    const { one, two, investmentId, operator, transactionId } = ctx;
    const { id, extraction, review } = await valuationReviewFixture();
    const selected = review.lines.slice(0, count).map((line) => line.id);
    const request = () => valuationApproval(id, review.revision, selected);
    const ledgerBefore = await valuationState();
    const approved = await one.request(`${INV}/decide`, request());
    const receipt = await approved.json();
    expect(receipt).toMatchObject({
      outcomes: selected.map((lineId) => ({ id: lineId, status: "applied", investmentId })),
    });
    // A legacy financial association must survive alongside the valuation receipt.
    await operator.query(
      "UPDATE panam.investment_review_lines SET transaction_id=$3 WHERE owner_id=$1 AND id=$2",
      [one.ownerId, selected[0], transactionId],
    );
    const before = await investmentReview(id);
    const ledgerAfter = await valuationState();
    const [rewrite, save] = await Promise.all([
      two(
        `${INV}/extract`,
        post({
          ...extraction,
          revision: before.revision,
          metadata: { institution: "Replacement" },
        }),
      ),
      two(
        `${INV}/decide`,
        post({ operation: "save", id, revision: before.revision, lines: [{ provenance: {} }] }),
      ),
    ]);
    expect([rewrite.status, save.status]).toEqual([409, 409]);
    const retry = await two(`${INV}/decide`, request());
    expect(await retry.json()).toEqual(receipt);
    expect(await investmentReview(id)).toEqual(before);
    expect(before.lines[0]).toMatchObject({
      transactionId,
      confirmed: { provenance: review.lines[0]!.extracted.provenance },
    });
    expect(ledgerAfter).toEqual({
      ...ledgerBefore,
      revision: ledgerBefore.revision + count,
      changes: ledgerBefore.changes + count,
    });
    expect(await valuationState()).toEqual(ledgerAfter);
    if (count === 1) {
      const ignore = await two(
        `${INV}/decide`,
        post({
          operation: "ignore",
          id,
          revision: before.revision,
          selected: [before.lines[1]!.id],
        }),
      );
      expect(ignore.status).toBe(200);
      expect((await investmentReview(id)).revision).not.toBe(before.revision);
      expect(await (await two(`${INV}/decide`, request())).json()).toEqual(receipt);
      expect(await valuationState()).toEqual(ledgerAfter);
    }
  },
);

async function waitForInvestmentLock(...patterns: string[]) {
  await expect
    .poll(async () =>
      Boolean(
        (
          await ctx.operator.query(
            "SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND state='active' AND wait_event_type='Lock' AND query LIKE ANY($1::text[])",
            [patterns],
          )
        ).rowCount,
      ),
    )
    .toBe(true);
}

it.each(["extract", "decide"])(
  "serializes concurrent investment %s behind an in-flight approval",
  async (operation) => {
    const { one, two, operator, investmentId } = ctx;
    const { id, extraction, review } = await valuationReviewFixture();
    const line = review.lines[0]!;
    const ledger = await valuationState();
    const gate = await operator.connect();
    let approved: Promise<Response> | undefined;
    let rewrite: Promise<Response> | undefined;
    try {
      await gate.query("BEGIN");
      await gate.query(
        "SELECT id FROM panam.investment_review_lines WHERE owner_id=$1 AND id=$2 FOR UPDATE",
        [one.ownerId, line.id],
      );
      approved = one.request(`${INV}/decide`, valuationApproval(id, review.revision, [line.id]));
      await waitForInvestmentLock(
        "SELECT id,kind,extracted,confirmed,decision,investment_id%FOR UPDATE",
      );
      rewrite = two(
        `${INV}/${operation}`,
        post({
          ...extraction,
          revision: review.revision,
          operation: "save",
          lines: [{ provenance: {} }],
        }),
      );
      await waitForInvestmentLock(
        "SELECT pg_advisory_xact_lock%",
        "DELETE FROM panam.investment_review_lines%",
        "UPDATE panam.investment_review_lines SET confirmed=%",
      );
    } finally {
      await gate.query("ROLLBACK");
      gate.release();
      await Promise.allSettled([approved, rewrite]);
    }
    expect(await (await approved)!.json()).toMatchObject({
      outcomes: [{ id: line.id, status: "applied", investmentId }],
    });
    expect((await rewrite)?.status).toBe(409);
    expect(await investmentReview(id)).toEqual({
      ...review,
      lines: [
        { ...line, decision: "applied", investmentId, confirmed: line.extracted },
        review.lines[1],
      ],
    });
    expect(await valuationState()).toEqual({
      ...ledger,
      revision: ledger.revision + 1,
      changes: ledger.changes + 1,
    });
  },
);

it("keeps ignored and corrected review identities across re-extraction and rejects stale writes", async () => {
  const { one, two } = ctx;
  const { id, extraction, review } = await valuationReviewFixture();
  const [ignored, pending] = review.lines;
  const ledger = await valuationState();
  const ignore = (revision: string) =>
    post({ operation: "ignore", id, revision, selected: [ignored!.id] });
  expect((await one.request(`${INV}/decide`, ignore(review.revision))).status).toBe(200);
  const afterIgnore = await investmentReview(id);
  const corrected = {
    ...pending!.extracted,
    marketValueMinor: { minor: 500_100, source: "5001.00" },
  };
  const save = (revision: string) =>
    post({ operation: "save", id, revision, lines: [{ provenance: {} }, corrected] });
  expect((await two(`${INV}/decide`, save(review.revision))).status).toBe(409);
  expect((await one.request(`${INV}/decide`, save(afterIgnore.revision))).status).toBe(200);
  const saved = await investmentReview(id);
  const staleApproval = await two(
    `${INV}/decide`,
    valuationApproval(id, afterIgnore.revision, [pending!.id]),
  );
  expect(await staleApproval.json()).toMatchObject({
    outcomes: [{ status: "failed", message: expect.stringMatching(/refresh/i) }],
  });
  expect((await two(`${INV}/decide`, ignore(afterIgnore.revision))).status).toBe(409);
  expect(await investmentReview(id)).toEqual(saved);

  const reversed = {
    ...extraction,
    revision: saved.revision,
    candidates: [...extraction.candidates].reverse(),
  };
  const results = await Promise.all([
    one.request(`${INV}/extract`, post(reversed)),
    two(`${INV}/extract`, post(reversed)),
  ]);
  expect(results.map((response) => response.status).sort()).toEqual([200, 409]);
  const after = await investmentReview(id);
  expect(after.lines).toEqual([
    { ...pending, ordinal: 0, confirmed: corrected },
    { ...ignored, ordinal: 1, decision: "ignored" },
  ]);
  expect(await valuationState()).toEqual(ledger);
});

it("rolls back extraction and review saves that fail after a write", async () => {
  const { one } = ctx;
  const { id, extraction, review } = await valuationReviewFixture();
  const ledger = await valuationState();
  // PostgreSQL JSONB rejects NUL after the preceding delete or correction.
  const invalid = "invalid\u0000jsonb";
  const failedExtraction = await one.request(
    `${INV}/extract`,
    post({
      ...extraction,
      revision: review.revision,
      candidates: [],
      metadata: { institution: invalid },
    }),
  );
  expect(failedExtraction.status).toBe(503);
  const failedSave = await one.request(
    `${INV}/decide`,
    post({
      operation: "save",
      id,
      revision: review.revision,
      lines: [
        { ...review.lines[0]!.extracted, securityName: "Changed" },
        { securityName: invalid },
      ],
    }),
  );
  expect(failedSave.status).toBe(503);
  expect(await investmentReview(id)).toEqual(review);
  expect(await valuationState()).toEqual(ledger);
});

it("end-to-end demat CAS: upload -> unlock -> parse -> extract -> approve valuation -> converge; no false cash flow", async () => {
  const { one, operator, investmentId } = ctx;
  const before = await operator.query(
    "SELECT current_value_minor FROM panam.investments WHERE id=$1",
    [investmentId],
  );
  const { id, unlocked } = await uploadAndUnlock(one.request, investmentPdf(CDSL_LINES));
  expect(unlocked.status).toBe("unlocked");
  const text = unlocked.text!;
  const investments = (
    await operator.query(
      "SELECT id,name,instrument_type,amount_minor,current_value_minor,last_valuation_date FROM panam.investments WHERE id=$1",
      [investmentId],
    )
  ).rows.map((r) => ({
    id: r.id,
    name: r.name,
    instrumentType: r.instrument_type,
    amountMinor: r.amount_minor,
    currentValueMinor: r.current_value_minor,
    lastValuationDate: r.last_valuation_date,
  })) as unknown as Investment[];
  const extraction = extractInvestmentDocument(text, investments);
  const cand = extraction.candidates.find((c) => c.kind === "holding-snapshot")!;
  expect(cand.isin).toBe("INE009A01021");
  expect(cand.marketValueMinor?.minor).toBe(2_500_000);
  expect(cand.quantity?.value).toBe("10.000");
  const saved = await one.request(
    `${INV}/extract`,
    post({
      id,
      revision: id,
      metadata: {
        institution: extraction.institution,
        periodStart: extraction.periodStart,
        periodEnd: extraction.periodEnd,
        valuationDate: extraction.valuationDate,
        format: extraction.format,
      },
      candidates: extraction.candidates,
    }),
  );
  expect(saved.status).toBe(200);
  const list = (await (await one.request(INV)).json()) as {
    imports: Array<{ id: string; lines: Array<{ id: string; kind: string }> }>;
  };
  const lineId = list.imports.find((i) => i.id === id)!.lines[0]!.id;
  const txBefore = (
    await operator.query("SELECT count(*)::int n FROM panam.transactions WHERE owner_id=$1", [
      one.ownerId,
    ])
  ).rows[0].n;
  const approve = await one.request(
    `${INV}/decide`,
    post({
      operation: "approve",
      id,
      revision: (await investmentReview(id)).revision,
      selected: [lineId],
      confirmed: true,
      investmentMapping: { [lineId]: investmentId },
    }),
  );
  expect(approve.status).toBe(200);
  const out = (await approve.json()) as {
    outcomes: Array<{ status: string; investmentId?: string }>;
  };
  expect(out.outcomes[0]!.status).toBe("applied");
  expect(out.outcomes[0]!.investmentId).toBe(investmentId);
  // valuation update applied; invested + history untouched
  const after = await operator.query(
    "SELECT current_value_minor, last_valuation_date, amount_minor, prior_amount_minor FROM panam.investments WHERE id=$1",
    [investmentId],
  );

  expect(Number(after.rows[0].current_value_minor)).toBe(2_500_000);
  expect(Number(after.rows[0].amount_minor)).toBe(100_000);
  expect(Number(after.rows[0].prior_amount_minor)).toBe(0);
  // historical valuation evidence is persisted alongside the snapshot
  const valRows = await operator.query(
    "SELECT valuations FROM panam.investments WHERE id=$1",
    [investmentId],
  );
  expect(valRows.rows).toHaveLength(1);
  const stored = valRows.rows[0]!.valuations as unknown as Array<{ marketValueMinor: number; confirmed: boolean; valuationDate: string; source: string }>;
  expect(stored.length).toBeGreaterThanOrEqual(1);
  expect(stored.some((v) => v.marketValueMinor === 2_500_000 && v.confirmed === true && v.source === id)).toBe(true);
  // no income/expense + no investment transaction created
  expect(
    (
      await operator.query("SELECT count(*)::int n FROM panam.transactions WHERE owner_id=$1", [
        one.ownerId,
      ])
    ).rows[0].n,
  ).toBe(txBefore);
  // exact net-worth effect: only currentValueMinor changes (invested unchanged); no cash flow; rebuild not faked
  const { investedValueMinor, investmentReturns } =
    await import("../src/domain/services/investment");
  const invRow = after.rows[0] as { amount_minor: string; prior_amount_minor: string };
  const invShape = {
    ...investmentShape(investmentId),
    amountMinor: Number(invRow.amount_minor),
    priorAmountMinor: Number(invRow.prior_amount_minor),
    currentValueMinor: 2_500_000,
  };
  expect(investedValueMinor(invShape, [])).toBe(100_000); // invested contribution history untouched
  expect(investmentReturns(invShape, [], "2026-07-01")).toMatchObject({
    investedMinor: 100_000,
    currentValueMinor: 2_500_000,
    absoluteReturnMinor: 2_400_000,
  });
  expect(
    (
      await operator.query(
        "SELECT count(*)::int n FROM panam.investment_occurrences WHERE parent_id=$1",
        [investmentId],
      )
    ).rows[0].n,
  ).toBe(1);
  void before;
});

it("repeated + concurrent approvals are idempotent; no duplicate valuation command", async () => {
  const { one, two, operator, investmentId } = ctx;
  const { id, unlocked } = await uploadAndUnlock(
    one.request,
    investmentPdf([...CDSL_LINES, "synthetic unique"], undefined),
  );
  expect(unlocked.status).toBe("unlocked");
  const extraction = extractInvestmentDocument(unlocked.text!, []);
  const cand = extraction.candidates.find((c) => c.kind === "holding-snapshot")!;
  await one.request(
    `${INV}/extract`,
    post({
      id,
      revision: id,
      candidates: extraction.candidates,
      // The real extraction flow (parseAndStore) always posts the document
      // valuation date; without it the undated evidence cannot be applied to a
      // holding that already carries dated confirmed valuations.
      metadata: { institution: extraction.institution, valuationDate: extraction.valuationDate },
    }),
  );
  const lineId = (
    (await (await one.request(INV)).json()) as {
      imports: Array<{ id: string; lines: Array<{ id: string }> }>;
    }
  ).imports.find((i) => i.id === id)!.lines[0]!.id;
  const revision = (await investmentReview(id)).revision;
  const before = await valuationState();
  const req = () =>
    post({
      operation: "approve",
      id,
      revision,
      selected: [lineId],
      confirmed: true,
      investmentMapping: { [lineId]: investmentId },
    });
  const [a, b] = await Promise.all([
    one.request(`${INV}/decide`, req()),
    (two as typeof fetch)(`${INV}/decide`, req()),
  ]);
  expect(a.status).toBe(200);
  expect(b.status).toBe(200);
  const retry = await one.request(`${INV}/decide`, req());
  expect(retry.status).toBe(200);
  const applied = (
    (await retry.json()) as { outcomes: Array<{ status: string; investmentId?: string }> }
  ).outcomes[0]!;
  expect(applied.status).toBe("applied");
  expect(applied.investmentId).toBe(investmentId);
  expect(await a.json()).toEqual({ outcomes: [applied] });
  expect(await b.json()).toEqual({ outcomes: [applied] });
  expect(await valuationState()).toEqual({
    ...before,
    revision: before.revision + 1,
    changes: before.changes + 1,
  });
  // single sync command for this line; valuation not duplicated
  const links = await operator.query(
    "SELECT count(*)::int n FROM panam.investment_review_lines WHERE import_id=$1 AND decision='applied'",
    [id],
  );
  expect(links.rows[0].n).toBe(1);
  void cand;
});

/** Dedicated holding row with a chosen valuation state (owner-isolated). */
async function seedValuationHolding(row: {
  currentValueMinor?: number;
  lastValuationDate?: string;
  valuations?: unknown;
}) {
  const { one, operator } = ctx;
  const id = randomUUID();
  await operator.query(
    `INSERT INTO panam.investments(owner_id,id,created_at_ms,updated_at_ms,device_id,instrument_type,name,amount_minor,date,note,is_recurring,is_active,is_paused,autopay_enabled,prior_amount_minor,current_value_minor,last_valuation_date,valuations)
     VALUES ($1,$2,0,0,'t','stock','RELIANCE INDUSTRIES',100000,'2026-01-01','',false,true,false,false,0,$3,$4,$5)`,
    [
      one.ownerId,
      id,
      row.currentValueMinor ?? null,
      row.lastValuationDate ?? null,
      row.valuations === undefined ? null : JSON.stringify(row.valuations),
    ],
  );
  return id;
}

async function approveCandidate(candidate: Record<string, unknown>, investmentId: string) {
  const { one } = ctx;
  const { id } = await uploadAndUnlock(one.request, investmentPdf([...CDSL_LINES, randomUUID()]));
  expect(
    (await one.request(`${INV}/extract`, post({ id, revision: id, candidates: [candidate] }))).status,
  ).toBe(200);
  const review = await investmentReview(id);
  expect(review.lines).toHaveLength(1);
  const lineId = review.lines[0]!.id;
  const decided = await one.request(
    `${INV}/decide`,
    post({
      operation: "approve",
      id,
      revision: review.revision,
      selected: [lineId],
      confirmed: true,
      investmentMapping: { [lineId]: investmentId },
    }),
  );
  expect(decided.status).toBe(200);
  return (await decided.json()) as { outcomes: Array<{ status: string; message?: string }> };
}

async function valuationRow(id: string) {
  const { operator } = ctx;
  const { rows } = await operator.query<{
    current_value_minor: string | null;
    last_valuation_date: string | null;
    valuations: unknown[] | null;
  }>(
    "SELECT current_value_minor, last_valuation_date::text AS last_valuation_date, valuations FROM panam.investments WHERE id=$1",
    [id],
  );
  return rows[0]!;
}

it("undated approval cannot supersede a dated confirmed valuation; no date fabricated", async () => {
  const { one, operator } = ctx;
  const holdingId = await seedValuationHolding({
    currentValueMinor: 1_300_000,
    lastValuationDate: "2026-07-01",
    valuations: [
      { id: "val-seed", valuationDate: "2026-07-01", marketValueMinor: 1_300_000, confirmed: true, createdAt: 0 },
    ],
  });
  const out = await approveCandidate(
    { kind: "holding-snapshot", securityName: "RELIANCE INDUSTRIES", marketValueMinor: 600_000 },
    holdingId,
  );
  expect(out.outcomes[0]!.status).toBe("failed");
  expect(out.outcomes[0]!.message).toContain("no reliable valuation date");
  const row = await valuationRow(holdingId);
  expect(Number(row.current_value_minor)).toBe(1_300_000); // dated confirmed value preserved
  expect(row.last_valuation_date).toBe("2026-07-01"); // snapshot pair stays consistent
  expect(row.valuations).toHaveLength(1); // no history entry, no fabricated date
  // no ledger side effect from the rejected approval
  expect(
    (
      await operator.query("SELECT count(*)::int n FROM panam.transactions WHERE owner_id=$1", [
        one.ownerId,
      ])
    ).rows[0].n,
  ).toBe(1);
});

it("undated approval still applies to a legacy undated holding without fabricating a date or history", async () => {
  const holdingId = await seedValuationHolding({ currentValueMinor: 500_000 });
  const out = await approveCandidate(
    { kind: "holding-snapshot", securityName: "RELIANCE INDUSTRIES", marketValueMinor: 600_000 },
    holdingId,
  );
  expect(out.outcomes[0]!.status).toBe("applied");
  const row = await valuationRow(holdingId);
  expect(Number(row.current_value_minor)).toBe(600_000); // legacy direct write preserved
  expect(row.last_valuation_date).toBeNull(); // never fabricated
  expect(row.valuations).toBeNull(); // no fabricated evidence
});

it("older approved valuation never supersedes newer confirmed evidence (chronological precedence)", async () => {
  const newer = {
    currentValueMinor: 1_300_000,
    lastValuationDate: "2026-07-01",
    valuations: [
      { id: "val-new", valuationDate: "2026-07-01", marketValueMinor: 1_300_000, confirmed: true, createdAt: 0 },
    ],
  };
  const holdingId = await seedValuationHolding(newer);
  const { id, unlocked } = await uploadAndUnlock(ctx.one.request, investmentPdf([
    ...CDSL_LINES.slice(0, 3),
    "INE009A01021 RELIANCE INDUSTRIES EQUITY quantity 10 market value INR 9000.00 2026-05-01",
  ]));
  const { candidates } = extractInvestmentDocument(unlocked.text!);
  expect((await ctx.one.request(`${INV}/extract`, post({ id, revision: id, candidates }))).status).toBe(200);
  const review = await investmentReview(id);
  expect(review.lines).toHaveLength(1);
  const [outcome] = await decideFinancial(post({
    operation: "approve", id, revision: review.revision, selected: [review.lines[0]!.id],
    confirmed: true, investmentMapping: { [review.lines[0]!.id]: holdingId },
  }));
  expect(outcome?.status).toBe("applied");
  const imported = await valuationRow(holdingId);
  const manual = await createTestDatabase();
  try {
    await manual.db.investments.add({ ...investmentShape(holdingId), ...newer });
    expect((await updateInvestmentPreservingPaid(createRepoContext(manual.db), holdingId, {
      currentValueMinor: 900_000,
      lastValuationDate: "2026-05-01",
    }, "2026-12-01")).ok).toBe(true);
    const holding = (await manual.db.investments.get(holdingId))!;
    expect(holding.currentValueMinor).toBe(1_300_000);
    expect(Number(imported.current_value_minor)).toBe(holding.currentValueMinor);
    expect(imported.last_valuation_date).toBe(holding.lastValuationDate);
    expect(imported.valuations).toHaveLength(2);
    expect(imported.valuations).toEqual(expect.arrayContaining(
      holding.valuations!.map(({ valuationDate, marketValueMinor, confirmed }) =>
        expect.objectContaining({ valuationDate, marketValueMinor, confirmed })),
    ));
    expect(imported.valuations).toContainEqual(expect.objectContaining({ source: id }));
  } finally {
    await manual.destroy();
  }
});

it("no silent application: requires explicit confirmation + investment mapping; ambiguous flagged", async () => {
  const { one, investmentId } = ctx;
  const { id, unlocked } = await uploadAndUnlock(
    one.request,
    investmentPdf([...CDSL_LINES, randomUUID()]),
  );
  const extraction = extractInvestmentDocument(unlocked.text!, []);
  await one.request(
    `${INV}/extract`,
    post({ id, revision: id, candidates: extraction.candidates }),
  );
  const lineId = (
    (await (await one.request(INV)).json()) as {
      imports: Array<{ id: string; lines: Array<{ id: string }> }>;
    }
  ).imports.find((i) => i.id === id)!.lines[0]!.id;
  // missing explicit confirmation
  expect(
    (
      await one.request(
        `${INV}/decide`,
        post({
          operation: "approve",
          id,
          revision: (await investmentReview(id)).revision,
          selected: [lineId],
          confirmed: false,
          investmentMapping: { [lineId]: investmentId },
        }),
      )
    ).status,
  ).toBe(400);
  // no investment mapping + no reliable match -> not silently applied
  // (use a candidate whose security cannot match any existing investment)
  const unmatchedId = await uploadAndUnlock(
    one.request,
    investmentPdf([
      "CDSL",
      "Account No XX9999",
      "INE999X01019 UNKNOWN SECURITY XYZ quantity 5 market value 1000.00",
    ]),
  );
  const ux = extractInvestmentDocument(unmatchedId.unlocked.text!, []);
  await one.request(
    `${INV}/extract`,
    post({ id: unmatchedId.id, revision: unmatchedId.id, candidates: ux.candidates }),
  );
  const uLine = (
    (await (await one.request(INV)).json()) as {
      imports: Array<{ id: string; lines: Array<{ id: string }> }>;
    }
  ).imports.find((i) => i.id === unmatchedId.id)!.lines[0]!.id;
  const noMap = await one.request(
    `${INV}/decide`,
    post({
      operation: "approve",
      id: unmatchedId.id,
      revision: (await investmentReview(unmatchedId.id)).revision,
      selected: [uLine],
      confirmed: true,
    }),
  );
  expect(noMap.status).toBe(200);
  expect(
    ((await noMap.json()) as { outcomes: Array<{ status: string }> }).outcomes[0]!.status,
  ).toBe("failed");
});

it("owner isolation: cross-user cannot read or change another owner's investment review", async () => {
  const { other } = ctx;
  const { id, review } = await valuationReviewFixture();
  // other owner list excludes it
  expect(JSON.stringify(await (await other(INV)).json())).not.toContain(id);
  // other owner cannot unlock
  expect(
    (await other(`${INV}/unlock`, post({ id, accountId: null, ruleId: null, institution: null })))
      .status,
  ).toBe(404);
  // other owner cannot extract onto it
  expect(
    (await other(`${INV}/extract`, post({ id, revision: review.revision, candidates: [] }))).status,
  ).toBe(404);
  expect(
    (
      await other(
        `${INV}/decide`,
        post({ operation: "save", id, revision: review.revision, lines: [] }),
      )
    ).status,
  ).toBe(404);
  expect(
    (
      await other(
        `${INV}/decide`,
        post({
          operation: "ignore",
          id,
          revision: review.revision,
          selected: [review.lines[0]!.id],
        }),
      )
    ).status,
  ).toBe(404);
  // other owner cannot delete source
  expect((await other(`${INV}/decide`, post({ operation: "delete-source", id }))).status).toBe(404);
  // other owner cannot approve
  const approve = await other(
    `${INV}/decide`,
    valuationApproval(id, review.revision, [review.lines[0]!.id]),
  );
  expect(await approve.json()).toMatchObject({
    outcomes: [{ status: "failed", message: "Investment candidate not found." }],
  });
  expect(await investmentReview(id)).toEqual(review);
});

it("source deletion preserves applied valuation + dedup evidence; retry-safe; unrelated untouched", async () => {
  const { one, operator, investmentId } = ctx;
  const bytes = investmentPdf([...CDSL_LINES, randomUUID()]);
  const sha = createHash("sha256").update(bytes).digest("hex");
  const { id, unlocked } = await uploadAndUnlock(one.request, bytes);
  const extraction = extractInvestmentDocument(unlocked.text!, []);
  await one.request(
    `${INV}/extract`,
    post({
      id,
      revision: id,
      candidates: extraction.candidates,
      metadata: {
        provenance: extraction.provenance,
        rejected: [{ text: "Raw rejected excerpt", reason: "synthetic" }],
        // The document valuation date is part of the real extraction contract
        // (parseAndStore); undated evidence cannot supersede dated valuations.
        valuationDate: extraction.valuationDate,
      },
    }),
  );
  const lineId = (
    (await (await one.request(INV)).json()) as {
      imports: Array<{ id: string; lines: Array<{ id: string }> }>;
    }
  ).imports.find((i) => i.id === id)!.lines[0]!.id;
  await one.request(
    `${INV}/decide`,
    post({
      operation: "approve",
      id,
      revision: (await investmentReview(id)).revision,
      selected: [lineId],
      confirmed: true,
      investmentMapping: { [lineId]: investmentId },
    }),
  );
  const valBefore = (
    await operator.query("SELECT current_value_minor FROM panam.investments WHERE id=$1", [
      investmentId,
    ])
  ).rows[0].current_value_minor;
  const appliedReview = await investmentReview(id);
  // delete source
  expect(
    (await one.request(`${INV}/decide`, post({ operation: "delete-source", id }))).status,
  ).toBe(200);
  expect(
    (await one.request(`${INV}/decide`, post({ operation: "delete-source", id }))).status,
  ).toBe(200); // retry
  // sha + evidence + applied link remain; source bytes removed; valuation intact
  const row = await operator.query(
    "SELECT source_bytes, source_deleted_at, encode(sha256,'hex') sha256 FROM panam.investment_imports WHERE id=$1",
    [id],
  );
  expect(row.rows[0].source_bytes).toBeNull();
  expect(row.rows[0].source_deleted_at).not.toBeNull();
  expect(row.rows[0].sha256).toBe(sha);
  expect(
    (
      await operator.query(
        "SELECT count(*)::int n FROM panam.investment_review_lines WHERE import_id=$1 AND decision='applied'",
        [id],
      )
    ).rows[0].n,
  ).toBe(1);
  expect(
    (
      await operator.query("SELECT current_value_minor FROM panam.investments WHERE id=$1", [
        investmentId,
      ])
    ).rows[0].current_value_minor,
  ).toBe(valBefore);
  const removedReview = await investmentReview(id);
  expect(removedReview.lines[0]).toMatchObject({
    fingerprint: appliedReview.lines[0]!.fingerprint,
    decision: "applied",
    investmentId,
    extracted: { sourceText: "", provenance: { isin: { sourceText: null } } },
  });
  expect(removedReview.metadata).not.toHaveProperty("rejected");
  // A normal re-upload finds the removed review without restoring it.
  const form = new FormData();
  form.set("file", new File([new Uint8Array(bytes)], "cas.pdf", { type: "application/pdf" }));
  const re = await one.request(`${INV}/source`, { method: "POST", body: form });
  expect(await re.json()).toMatchObject({ id, duplicate: true, sourceRemoved: true });
  expect(await investmentReview(id)).toEqual(removedReview);
  form.set("restoreId", id);
  const restore = await one.request(`${INV}/source`, { method: "POST", body: form });
  expect(await restore.json()).toMatchObject({ id, restored: true });
  expect(await investmentReview(id)).toEqual({ ...removedReview, sourceDeletedAt: null });
  expect(
    (
      await operator.query("SELECT current_value_minor FROM panam.investments WHERE id=$1", [
        investmentId,
      ])
    ).rows[0].current_value_minor,
  ).toBe(valBefore);
});

it("encrypted investment PDF unlock reuses PDF password management; no password material leaked", async () => {
  const { one, operator } = ctx;
  const PW = "cas-secret-42";
  const { id, unlocked } = await uploadAndUnlock(one.request, investmentPdf(CDSL_LINES, PW), PW);
  expect(unlocked.status).toBe("unlocked");
  // wrong password
  const form = new FormData();
  form.set(
    "file",
    new File([new Uint8Array(investmentPdf(CDSL_LINES, PW))], "c.pdf", { type: "application/pdf" }),
  );
  const created = await one.request(`${INV}/source`, { method: "POST", body: form });
  const sid = ((await created.json()) as { id: string }).id;
  // (duplicate sha -> same id); unlock without password -> password-required
  const noPw = await one.request(
    `${INV}/unlock`,
    post({ id: sid, accountId: null, ruleId: null, institution: null }),
  );
  expect(["password-required", "unlocked"]).toContain(
    ((await noPw.json()) as { status: string }).status,
  );
  expect(
    JSON.stringify(
      await (
        await one.request(
          `${INV}/unlock`,
          post({ id: sid, accountId: null, ruleId: null, institution: null }),
        )
      ).json(),
    ),
  ).not.toContain(PW);
  // no credential material in responses
  const list = JSON.stringify(await (await one.request(INV)).json());
  expect(list).not.toContain(PW);
  expect(list.toLowerCase()).not.toMatch(/password|ciphertext|nonce|key_id/);
  expect(
    (await operator.query("SELECT count(*)::int n FROM panam.investment_imports WHERE id=$1", [id]))
      .rows[0].n,
  ).toBe(1);
});

const approvalSecurity = "INE009A01029 SYNTHETIC EQUITY";
const directCharges = [
  { description: "Brokerage", amountMinor: 101 },
  { description: "Exchange fee", amountMinor: 15 },
];
const historicalPurchase = {
  kind: "purchase",
  directCharges: { complete: true, items: directCharges },
} satisfies InvestmentApproval;

async function downloadApprovalWorkspace() {
  const response = await ctx.one.request("/api/workspace");
  expect(response.status).toBe(200);
  return await response.json() as Awaited<ReturnType<ReturnType<typeof workspaceService>["download"]>>;
}

async function financialReview(
  lines: string[],
  edit?: (candidate: Record<string, unknown>) => Record<string, unknown>,
  staged = false,
) {
  const bytes = investmentPdf([
    ...CDSL_LINES.slice(0, 3),
    "Currency INR",
    ...lines,
    `Page 1 ${randomUUID()}`,
  ]);
  let attachment: { messageId: string; attachmentId: string } | undefined;
  if (staged) {
    attachment = { messageId: randomUUID(), attachmentId: randomUUID() };
    await ctx.operator.query(
      `INSERT INTO panam.email_import_messages(owner_id,id,gmail_id,sender,subject,received_at)
       VALUES($1,$2,$2::uuid::text,'broker@example.invalid','Synthetic demat statement',now())`,
      [ctx.one.ownerId, attachment.messageId],
    );
    await ctx.operator.query(
      `INSERT INTO panam.email_import_attachments(owner_id,id,message_id,gmail_part_id,filename,sha256,bytes)
       VALUES($1,$2,$3,'1','cas.pdf',$4,$5)`,
      [ctx.one.ownerId, attachment.attachmentId, attachment.messageId,
        createHash("sha256").update(bytes).digest("hex"), bytes],
    );
  }
  const { id, unlocked } = await uploadAndUnlock(ctx.one.request, bytes, undefined, attachment);
  expect(unlocked.status).toBe("unlocked");
  const extraction = extractInvestmentDocument(unlocked.text!);
  const candidates = extraction.candidates
    .filter(({ kind }) => kind === "investment-transaction" || kind === "cash-flow-event")
    .map((candidate) => ({ ...candidate, sourceProof: unlocked.sourceProofs?.[candidate.sourceLine] }));
  expect(candidates).toHaveLength(lines.length);
  expect(candidates.every(({ sourceProof }) => sourceProof)).toBe(true);
  const saved = await ctx.one.request(`${INV}/extract`, post({
    id, revision: id, candidates: edit ? candidates.map(edit) : candidates,
  }));
  expect(saved.status).toBe(200);
  return investmentReview(id);
}

function approvalRequest(
  review: InvestmentImportView,
  selections: { index: number; investmentId: string; approval: InvestmentApproval }[],
) {
  const selected = selections.map(({ index }) => review.lines[index]!.id);
  return post({
    operation: "approve",
    id: review.id,
    revision: review.revision,
    selected,
    confirmed: true,
    investmentMapping: Object.fromEntries(selections.map(({ investmentId }, i) => [selected[i], investmentId])),
    financialApprovals: Object.fromEntries(selections.map(({ approval }, i) => [selected[i], approval])),
  });
}

async function decideFinancial(init: RequestInit, request = ctx.one.request) {
  const response = await request(`${INV}/decide`, init);
  expect(response.status).toBe(200);
  return (await response.json() as {
    outcomes: { status: string; message?: string; investmentId?: string }[];
  }).outcomes;
}

async function publishApprovalFixtures(changes: { store: string; id: string; row: object }[]) {
  const { checkpoint } = await downloadApprovalWorkspace();
  const response = await ctx.one.request("/api/sync/push", post({
    version: 1, id: randomUUID(), base: checkpoint, changes: changes.map((row) => changeSchema.parse(row)),
  }));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    acknowledged: { ...checkpoint, revision: checkpoint.revision + 1 },
  });
}

function approvalHolding(overrides: Partial<Investment> = {}): Investment {
  return {
    ...investmentShape(randomUUID()),
    name: "Synthetic",
    isin: "INE009A01029",
    amountMinor: 0,
    acquisition: { quantityComplete: true, costComplete: true, lots: [] },
    ...overrides,
  };
}

it("M8 approves exact purchase, FIFO sale, cash dividend, actual withholding, fee, tax and direct reinvestment with manual parity and V2 restore", async () => {
  const holding = approvalHolding();
  await publishApprovalFixtures([{ store: "investments", id: holding.id, row: holding }]);
  const before = await downloadApprovalWorkspace();
  const cache = new PanamDatabase(cloudWorkspaceName(ctx.one.ownerId));
  const manual = await createTestDatabase();
  const restored = await createTestDatabase();
  try {
    await hydrateWorkspace(ctx.one.ownerId, before.workspace, before.initialDigest, before.checkpoint);
    const review = await financialReview([
      `${approvalSecurity} purchase 2026-02-01 quantity 2.1250 price INR 80.125`,
      `${approvalSecurity} sale 2026-03-01 quantity 1 price INR 120.125`,
      `${approvalSecurity} dividend INR 10.00 TDS INR 1.30 2026-04-01`,
      `${approvalSecurity} fee INR 2.21 2026-04-02`,
      `${approvalSecurity} tax INR 3.45 2026-04-03`,
      `${approvalSecurity} dividend INR 10.00 reinvestment quantity 0.1250 price INR 70.0025 TDS INR 1.30 2026-04-04 acquired on 2026-04-05`,
    ]);
    const saleCharges = [
      { description: "Brokerage", amountMinor: 17 },
      { description: "Exchange fee", amountMinor: 5 },
    ];
    const grossAmountMinor = 1000;
    const withheldAmountMinor = 130;
    const netAmountMinor = 870;
    const approvals: InvestmentApproval[] = [
      historicalPurchase,
      { kind: "sale", chargesComplete: true, directCharges: saleCharges },
      { kind: "dividend", grossAmountMinor, netAmountMinor, withheldAmountMinor },
      { kind: "charge", grossAmountMinor: 221, netAmountMinor: 221 },
      { kind: "tax", grossAmountMinor: 345, netAmountMinor: 345 },
      { kind: "dividend", grossAmountMinor, netAmountMinor, withheldAmountMinor, reinvestedOn: "2026-04-05" },
    ];
    const request = () => approvalRequest(review, approvals.map((approval, index) => ({
      index, investmentId: holding.id, approval,
    })));
    const results = await decideFinancial(request());
    expect(results).toEqual(approvals.map(() => expect.objectContaining({ status: "applied", investmentId: holding.id })));
    expect(await decideFinancial(request(), ctx.two)).toEqual(results);
    const after = await downloadApprovalWorkspace();
    expect(after.checkpoint.revision).toBe(before.checkpoint.revision + approvals.length);
    const pull = await ctx.two(`/api/sync/pull?epoch=${before.checkpoint.epoch}&after=${before.checkpoint.revision}`);
    const commits = pullSchema.parse(await pull.json()).commits;
    expect(commits).toHaveLength(6);
    for (const commit of commits) expect(commit.changes.map(({ store }) => store)).toEqual(["investments"]);
    expect(await syncWorkspace(createRepoContext(cache), ctx.one.ownerId, new AbortController().signal, ctx.two)).toBe("synced");

    const imported = (await cache.investments.get(holding.id))!;
    const ids = review.lines.map(({ id }) => id);
    const manualCtx = createRepoContext(manual.db);
    await manual.db.investments.add(holding);
    const bought = await recordInvestmentPurchase(manualCtx, {
      id: ids[0]!, investmentId: holding.id, acquiredOn: "2026-02-01", quantity: "2.1250",
      unitPriceDecimal: "80.125", payment: { kind: "historical" },
      directCharges: historicalPurchase.directCharges,
    });
    const sold = await recordInvestmentDisposal(manualCtx, {
      id: ids[1]!, investmentId: holding.id, disposedOn: "2026-03-01", quantity: "1",
      unitPriceDecimal: "120.125", directCharges: saleCharges, proceeds: { kind: "historical" },
    });
    expect(bought.ok && sold.ok).toBe(true);
    for (const [offset, input] of [
      { occurredOn: "2026-04-01", kind: "cashDividend", grossAmountMinor, netAmountMinor, withheldAmountMinor },
      { occurredOn: "2026-04-02", kind: "fee", grossAmountMinor: 221, netAmountMinor: 221 },
      { occurredOn: "2026-04-03", kind: "tax", grossAmountMinor: 345, netAmountMinor: 345 },
      { occurredOn: "2026-04-04", kind: "cashDividend", grossAmountMinor, netAmountMinor, withheldAmountMinor,
        reinvestment: { lotId: ids[5]!, acquiredOn: "2026-04-05", quantity: "0.125", unitPriceDecimal: "70.0025", costMinor: 870 } },
    ].entries()) {
      const recorded = await recordInvestmentDistribution(manualCtx, {
        ...input, kind: input.kind as "cashDividend" | "fee" | "tax",
        id: ids[offset + 2]!, investmentId: holding.id, proceeds: { kind: "historical" },
      });
      expect(recorded.ok).toBe(true);
    }
    const manuallyRecorded = (await manual.db.investments.get(holding.id))!;
    function withSource<T extends { id: string }>(row: T) {
      return { ...row, sourceEvidence: `demat:${review.id}:${row.id}` };
    }
    expect(imported.acquisition?.lots).toEqual([
      withSource(manuallyRecorded.acquisition!.lots[0]!),
      manuallyRecorded.acquisition!.lots[1],
    ]);
    expect(imported.disposals).toEqual(manuallyRecorded.disposals?.map(withSource));
    expect(imported.distributions).toEqual(manuallyRecorded.distributions?.map(withSource));
    expect(investmentPosition(imported, "2026-12-01")).toEqual(investmentPosition(manuallyRecorded, "2026-12-01"));
    expect(imported.acquisition?.lots[0]).toMatchObject({ quantity: "2.125", unitPriceDecimal: "80.125", sourceEvidence: `demat:${review.id}:${ids[0]}` });
    expect(acquisitionCostMinor(imported.acquisition!.lots[0]!)).toEqual({ ok: true, value: 17143 });
    expect(imported.disposals?.[0]).toMatchObject({
      authoritativeGrossMinor: 12013, netProceedsMinor: 11991,
      allocations: [{ lotId: ids[0], quantity: "1", costMinor: expect.any(Number) }],
    });
    expect(imported.distributions?.[0]).toMatchObject({ grossAmountMinor, netAmountMinor, withheldAmountMinor });
    expect(imported.acquisition?.lots[1]).toMatchObject({
      reinvestmentFrom: ids[5], acquiredOn: "2026-04-05", quantity: "0.125",
      unitPriceDecimal: "70.0025", confirmedGrossAmountMinor: 870,
    });
    expect(acquisitionCostMinor(imported.acquisition!.lots[1]!)).toEqual({ ok: true, value: 870 });
    expect(after.workspace.backup.accounts).toEqual(before.workspace.backup.accounts);
    expect(after.workspace.backup.transactions).toEqual(before.workspace.backup.transactions);
    expect(after.workspace.backup.investmentOccurrences).toEqual(before.workspace.backup.investmentOccurrences);
    expect(after.workspace.backup.settings).toEqual(before.workspace.backup.settings);
    const backup = await exportV2Backup(cache);
    expect((await restoreBackup(restored.db, backup)).ok).toBe(true);
    expect(await restored.db.investments.get(holding.id)).toEqual(imported);
    expect(await restored.db.accounts.toArray()).toEqual(await cache.accounts.toArray());
    expect(await restored.db.transactions.toArray()).toEqual(await cache.transactions.toArray());
    expect(await restored.db.settings.get("app")).toEqual({
      ...await cache.settings.get("app"),
      updatedAt: expect.any(Number),
    });
    expect(JSON.parse(backup)).not.toHaveProperty("commandReceipts");
    await expect(exportV1Backup(restored.db)).rejects.toThrow(/V1 export/);
  } finally {
    await cache.delete();
    await manual.destroy();
    await restored.destroy();
  }
});

it("M8 handles concurrent approval, conflicting identity reuse, independent sibling commit, rollback and retry", async () => {
  const holding = approvalHolding();
  delete holding.acquisition;
  await publishApprovalFixtures([{ store: "investments", id: holding.id, row: holding }]);
  const review = await financialReview([
    `${approvalSecurity} purchase 2026-02-02 quantity 1.125 price INR 80.008`,
    `${approvalSecurity} purchase 2026-02-03 quantity 2.125 price INR 80.009`,
  ]);
  const input = (index: number, approval: InvestmentApproval = historicalPurchase) => ({
    index, investmentId: holding.id, approval,
  });
  const request = (...selected: number[]) => approvalRequest(review, selected.map((index) => input(index)));
  const before = await downloadApprovalWorkspace();
  const failId = review.lines[1]!.id;
  await ctx.operator.query(`
    CREATE FUNCTION panam.m8_abort_approval() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.id = '${failId}'::uuid AND NEW.decision = 'applied' THEN
        RAISE EXCEPTION 'Synthetic approval persistence failure';
      END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER m8_abort_approval BEFORE UPDATE ON panam.investment_review_lines
    FOR EACH ROW EXECUTE FUNCTION panam.m8_abort_approval();
  `);
  try {
    const bad = await decideFinancial(request(1));
    expect(bad).toEqual([expect.objectContaining({ status: "failed" })]);
    expect((await downloadApprovalWorkspace()).workspace.backup).toEqual(before.workspace.backup);
    expect((await downloadApprovalWorkspace()).checkpoint).toEqual(before.checkpoint);
    expect((await investmentReview(review.id)).lines[1]?.decision).toBeNull();
    expect((await ctx.operator.query("SELECT id FROM panam.command_receipts WHERE owner_id=$1 AND id=$2", [
      ctx.one.ownerId, failId,
    ])).rowCount).toBe(0);
    const [first, concurrent] = await Promise.all([
      decideFinancial(request(0, 1)),
      decideFinancial(request(0), ctx.two),
    ]);
    expect(first.map(({ status }) => status)).toEqual(["applied", "failed"]);
    expect(concurrent).toEqual(first.slice(0, 1));
    const after = await downloadApprovalWorkspace();
    expect(after.checkpoint.revision).toBe(before.checkpoint.revision + 1);
    expect(after.workspace.backup.investments.find(({ id }) => id === holding.id)?.acquisition?.lots).toHaveLength(1);
    const conflict = await decideFinancial(approvalRequest(review, [
      input(0, { kind: "purchase", directCharges: { complete: false, items: [] } }),
    ]));
    expect(conflict).toEqual([expect.objectContaining({ status: "failed", message: expect.stringMatching(/already used/) })]);
    expect((await downloadApprovalWorkspace()).checkpoint).toEqual(after.checkpoint);
  } finally {
    await ctx.operator.query("DROP TRIGGER m8_abort_approval ON panam.investment_review_lines; DROP FUNCTION panam.m8_abort_approval()");
  }
  const unknown: InvestmentApproval = { kind: "purchase", directCharges: { complete: false, items: [] } };
  const retry = () => approvalRequest(review, [input(1, unknown)]);
  expect(await decideFinancial(retry())).toEqual([expect.objectContaining({ status: "applied" })]);
  expect(await decideFinancial(retry())).toEqual([expect.objectContaining({ status: "applied" })]);
  const after = await downloadApprovalWorkspace();
  const stored = after.workspace.backup.investments.find(({ id }) => id === holding.id)!;
  expect(stored.acquisition).toMatchObject({ quantityComplete: false, costComplete: false });
  expect(stored.acquisition?.lots).toHaveLength(2);
  expect(acquisitionCostMinor(stored.acquisition!.lots[1]!)).toEqual({ ok: true, value: undefined });
  expect(after.checkpoint.revision).toBe(before.checkpoint.revision + 2);
  expect(after.workspace.backup.transactions).toEqual(before.workspace.backup.transactions);
});

it("M8 rejects altered or insufficient source evidence, foreign source lines, foreign holdings and incompatible mappings", async () => {
  const holding = approvalHolding();
  const mismatch = approvalHolding({ isin: "INE002A01018" });
  await publishApprovalFixtures([holding, mismatch].map((row) => ({ store: "investments", id: row.id, row })));
  const valid = await financialReview([`${approvalSecurity} purchase 2026-03-10 quantity 1 price INR 80.00`]);
  const altered = await financialReview(
    [`${approvalSecurity} purchase 2026-03-11 quantity 1 price INR 80.00`],
    (candidate) => ({ ...candidate, quantity: { value: "1000", source: "1" } }),
  );
  const insufficient = await financialReview([`${approvalSecurity} purchase 2026-03-12 quantity 1`]);
  const tax = await financialReview([`${approvalSecurity} TDS INR 1.10 2026-03-12`]);
  const before = await downloadApprovalWorkspace();
  const request = (review: InvestmentImportView, investmentId = holding.id, approval: InvestmentApproval = historicalPurchase) =>
    approvalRequest(review, [{ index: 0, investmentId, approval }]);
  for (const outcome of [
    await decideFinancial(request(valid), ctx.other),
    await decideFinancial(request({ ...valid, lines: altered.lines })),
    await decideFinancial(request(valid, ctx.foreignInvestmentId)),
    await decideFinancial(request(valid, mismatch.id)),
    await decideFinancial(request(altered)),
    await decideFinancial(request(insufficient)),
    await decideFinancial(request(tax, holding.id, { kind: "tax", grossAmountMinor: 110, netAmountMinor: 110 })),
    await decideFinancial(request(valid, holding.id, { kind: "sale", chargesComplete: true, directCharges: [] })),
  ]) expect(outcome).toEqual([expect.objectContaining({ status: "failed" })]);
  expect((await downloadApprovalWorkspace()).checkpoint).toEqual(before.checkpoint);
  expect((await downloadApprovalWorkspace()).workspace.backup).toEqual(before.workspace.backup);
  expect((await investmentReview(valid.id)).lines[0]?.decision).toBeNull();
  expect(await decideFinancial(request(valid))).toEqual([expect.objectContaining({ status: "applied" })]);
  const overlapping = await financialReview([valid.lines[0]!.extracted.sourceText]);
  expect(await decideFinancial(request(overlapping))).toEqual([
    expect.objectContaining({ status: "failed", message: expect.stringMatching(/already been approved/) }),
  ]);
  expect((await downloadApprovalWorkspace()).checkpoint.revision).toBe(before.checkpoint.revision + 1);
});

it("M8 links an already booked purchase without rewriting the debit or adding a contribution", async () => {
  const local = await createTestDatabase();
  const localCtx = createRepoContext(local.db);
  try {
    const fixtures = await runUnitOfWork(localCtx, async (uow) => {
      const bank = await uow.accounts.create({ name: "Synthetic linked account", type: "bank", balanceMinor: 500_000 });
      const transaction = await uow.transactions.create({
        amountMinor: 17143,
        accountId: bank.id,
        type: "expense",
        note: "Booked evidence",
        localDate: "2026-02-15",
        occurredAt: startOfLocalDayInstant("2026-02-15"),
        isSplit: false,
        isLendingRepayment: false,
        isCardPaymentSettlement: false,
      });
      const holding = approvalHolding({ accountId: bank.id, amountMinor: transaction.amountMinor, linkedTransactionId: transaction.id });
      return { bank: (await uow.accounts.get(bank.id))!, transaction, holding };
    });
    const { bank, transaction, holding } = fixtures;
    await local.db.investments.add(holding);
    await publishApprovalFixtures([
      { store: "accounts", id: bank.id, row: bank },
      { store: "transactions", id: transaction.id, row: transaction },
      { store: "investments", id: holding.id, row: holding },
    ]);
    const before = await downloadApprovalWorkspace();
    const review = await financialReview([`${approvalSecurity} purchase 2026-02-15 quantity 2.125 price INR 80.125`]);
    const lineId = review.lines[0]!.id;
    const approve = (existingTransactionId: string) => approvalRequest(review, [{
      index: 0, investmentId: holding.id, approval: { ...historicalPurchase, existingTransactionId },
    }]);
    for (const otherId of [ctx.transactionId, ctx.foreignTransactionId, randomUUID()]) {
      expect(await decideFinancial(approve(otherId))).toEqual([expect.objectContaining({ status: "failed" })]);
    }
    const wrongDate = await financialReview([
      `${approvalSecurity} purchase 2026-02-16 quantity 2.125 price INR 80.125`,
    ]);
    expect(await decideFinancial(approvalRequest(wrongDate, [{
      index: 0, investmentId: holding.id, approval: { ...historicalPurchase, existingTransactionId: transaction.id },
    }]))).toEqual([expect.objectContaining({ status: "failed", message: expect.stringMatching(/cost and date/) })]);
    expect((await downloadApprovalWorkspace()).checkpoint).toEqual(before.checkpoint);
    expect(await decideFinancial(approve(transaction.id))).toEqual([expect.objectContaining({ status: "applied" })]);
    expect(await decideFinancial(approve(transaction.id))).toEqual([expect.objectContaining({ status: "applied" })]);
    const after = await downloadApprovalWorkspace();
    const manual = await recordInvestmentPurchase(localCtx, {
      id: lineId, investmentId: holding.id, acquiredOn: "2026-02-15",
      quantity: "2.125", unitPriceDecimal: "80.125", directCharges: historicalPurchase.directCharges,
      payment: { kind: "linked", transactionId: transaction.id },
    });
    if (!manual.ok) throw Error(manual.error.message);
    expect(after.checkpoint.revision).toBe(before.checkpoint.revision + 1);
    expect(after.workspace.backup.accounts).toEqual(before.workspace.backup.accounts);
    expect(after.workspace.backup.transactions).toEqual(before.workspace.backup.transactions);
    expect(after.workspace.backup.investmentOccurrences).toEqual(before.workspace.backup.investmentOccurrences);
    expect(after.workspace.backup.investments.find(({ id }) => id === holding.id)?.acquisition?.lots).toEqual([
      { ...manual.value, sourceEvidence: `demat:${review.id}:${lineId}` },
    ]);
    expect((await investmentReview(review.id)).lines[0]).toMatchObject({
      decision: "applied", investmentId: holding.id, transactionId: transaction.id,
    });
  } finally {
    await local.destroy();
  }
});

it("M8 approves a same-owner FIFO transfer through both postimages and rejects unauthorized or incompatible targets", async () => {
  const local = await createTestDatabase();
  const localCtx = createRepoContext(local.db);
  try {
    const accounts = await runUnitOfWork(localCtx, async (uow) => [
      await uow.accounts.create({ name: "Synthetic from", type: "bank", balanceMinor: 17_000 }),
      await uow.accounts.create({ name: "Synthetic to", type: "bank", balanceMinor: 21_000 }),
    ]);
    const source = approvalHolding({
      name: "Synthetic source",
      accountId: accounts[0]!.id,
      acquisition: {
        quantityComplete: true,
        costComplete: true,
        lots: [{
          id: randomUUID(), acquiredOn: "2026-02-01", quantity: "2.125",
          unitPriceDecimal: "80.125", directCharges: historicalPurchase.directCharges,
        }],
      },
    });
    const destination = approvalHolding({ name: "Synthetic destination", accountId: accounts[1]!.id });
    const incompatible = approvalHolding({ isin: "INE002A01018", accountId: accounts[1]!.id });
    const sameAccount = approvalHolding({ accountId: accounts[0]!.id });
    await local.db.investments.bulkAdd([source, destination]);
    await publishApprovalFixtures([
      ...accounts.map((row) => ({ store: "accounts", id: row.id, row })),
      ...[source, destination, incompatible, sameAccount].map((row) => ({ store: "investments", id: row.id, row })),
    ]);
    const review = await financialReview([
      `${approvalSecurity} transfer out 2026-03-01 quantity 1.06250`,
      `${approvalSecurity} transfer in 2026-03-02 quantity 1`,
    ]);
    const before = await downloadApprovalWorkspace();
    const request = (destinationId: string, index = 0) => approvalRequest(review, [{
      index, investmentId: source.id, approval: { kind: "transfer", destinationId },
    }]);
    for (const invalid of [randomUUID(), ctx.foreignInvestmentId, source.id, sameAccount.id, incompatible.id])
      expect(await decideFinancial(request(invalid))).toEqual([expect.objectContaining({ status: "failed" })]);
    expect(await decideFinancial(request(destination.id, 1))).toEqual([expect.objectContaining({ status: "failed" })]);
    expect((await downloadApprovalWorkspace()).checkpoint).toEqual(before.checkpoint);
    await ctx.operator.query(`
      CREATE FUNCTION panam.m8_abort_transfer() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.id = '${destination.id}' AND NEW.transfers IS NOT NULL THEN
          RAISE EXCEPTION 'Synthetic destination write failure';
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER m8_abort_transfer BEFORE UPDATE ON panam.investments
      FOR EACH ROW EXECUTE FUNCTION panam.m8_abort_transfer();
    `);
    try {
      expect(await decideFinancial(request(destination.id))).toEqual([expect.objectContaining({ status: "failed" })]);
      const rolledBack = await downloadApprovalWorkspace();
      expect(rolledBack.checkpoint).toEqual(before.checkpoint);
      expect(rolledBack.workspace.backup).toEqual(before.workspace.backup);
      expect((await investmentReview(review.id)).lines[0]?.decision).toBeNull();
    } finally {
      await ctx.operator.query("DROP TRIGGER m8_abort_transfer ON panam.investments; DROP FUNCTION panam.m8_abort_transfer()");
    }
    expect(await decideFinancial(request(destination.id))).toEqual([expect.objectContaining({ status: "applied" })]);
    expect(await decideFinancial(request(destination.id))).toEqual([expect.objectContaining({ status: "applied" })]);

    const lineId = review.lines[0]!.id;
    const manualInput = {
      id: lineId, sourceId: source.id, destinationId: destination.id,
      transferredOn: "2026-03-01", quantity: "1.0625",
    };
    const plan = previewInvestmentTransfer(source, destination, manualInput);
    if (!plan.ok) throw Error(plan.error.message);
    const manual = await investmentsRepository(localCtx).recordTransfer(manualInput, plan.value.transfer);
    if (!manual.ok) throw Error(manual.error.message);
    const after = await downloadApprovalWorkspace();
    const sourceAfter = after.workspace.backup.investments.find(({ id }) => id === source.id)!;
    const destinationAfter = after.workspace.backup.investments.find(({ id }) => id === destination.id)!;
    const provenance = `demat:${review.id}:${lineId}`;
    expect(sourceAfter.transfers).toEqual([{ ...manual.value, sourceEvidence: provenance }]);
    expect(destinationAfter.transfers).toEqual(sourceAfter.transfers);
    const sourcePosition = investmentPosition(sourceAfter, "2026-03-02");
    const destinationPosition = investmentPosition(destinationAfter, "2026-03-02");
    if (!sourcePosition.ok || !destinationPosition.ok) throw Error("Missing transferred positions");
    expect(sourcePosition.value.quantity).toBe("1.0625");
    expect(destinationPosition.value.quantity).toBe("1.0625");
    const fromBasis = sourcePosition.value.remainingCostMinor;
    const toBasis = destinationPosition.value.remainingCostMinor;
    if (fromBasis === undefined || toBasis === undefined) throw Error("Known basis became unknown after transfer");
    expect(fromBasis + toBasis).toBe(17143);
    expect(after.workspace.backup.accounts).toEqual(before.workspace.backup.accounts);
    expect(after.workspace.backup.transactions).toEqual(before.workspace.backup.transactions);
    expect(after.checkpoint.revision).toBe(before.checkpoint.revision + 1);
    const pull = await ctx.two(`/api/sync/pull?epoch=${before.checkpoint.epoch}&after=${before.checkpoint.revision}`);
    expect(pullSchema.parse(await pull.json()).commits).toEqual([{
      revision: after.checkpoint.revision,
      changes: expect.arrayContaining([
        expect.objectContaining({ store: "investments", id: source.id }),
        expect.objectContaining({ store: "investments", id: destination.id }),
      ]),
    }]);
  } finally {
    await local.destroy();
  }
});

it("M8 preserves unknown cost through FIFO approval and rejects a sale with incomplete unit history", async () => {
  const holding = approvalHolding({
    acquisition: {
      lots: [{ id: randomUUID(), acquiredOn: "2026-02-01", quantity: "2.125" }],
      quantityComplete: true,
      costComplete: false,
    },
  });
  const incomplete = approvalHolding({
    acquisition: { ...holding.acquisition!, quantityComplete: false },
  });
  await publishApprovalFixtures([holding, incomplete].map((row) => ({
    store: "investments", id: row.id, row,
  })));
  const review = await financialReview([
    `${approvalSecurity} sale 2026-03-01 quantity 1.125 price INR 120.125 gross sale amount INR 135.00`,
  ]);
  const approval: InvestmentApproval = {
    kind: "sale", chargesComplete: true, directCharges: [{ description: "Fee", amountMinor: 12 }],
  };
  const input = (investmentId: string, confirmed: InvestmentApproval = approval) =>
    approvalRequest(review, [{ index: 0, investmentId, approval: confirmed }]);
  const before = await downloadApprovalWorkspace();
  expect(await decideFinancial(input(incomplete.id, { ...approval, confirmedGrossAmountMinor: 13500 }))).toEqual([
    expect.objectContaining({ status: "failed" }),
  ]);
  expect(await decideFinancial(input(holding.id))).toEqual([expect.objectContaining({ status: "failed" })]);
  expect((await downloadApprovalWorkspace()).checkpoint).toEqual(before.checkpoint);

  expect(await decideFinancial(input(holding.id, { ...approval, confirmedGrossAmountMinor: 13500 }))).toEqual([
    expect.objectContaining({ status: "applied" }),
  ]);
  const after = await downloadApprovalWorkspace();
  const result = after.workspace.backup.investments.find(({ id }) => id === holding.id)!;
  expect(result.disposals?.[0]).toMatchObject({
    calculatedGrossMinor: 13514,
    authoritativeGrossMinor: 13500,
    netProceedsMinor: 13488,
    allocations: [{ lotId: holding.acquisition!.lots[0]!.id, quantity: "1.125" }],
  });
  expect(result.disposals?.[0]).not.toHaveProperty("realizedGainMinor");
  expect(investmentPosition(result, "2026-03-02")).toMatchObject({
    ok: true,
    value: { quantity: "1", unknownRealizedCount: 1, remainingCostMinor: undefined },
  });
  expect(after.workspace.backup.transactions).toEqual(before.workspace.backup.transactions);
  expect(after.checkpoint.revision).toBe(before.checkpoint.revision + 1);
});

it("M8 attaches a cash dividend to its already-booked net receipt without another credit", async () => {
  const local = await createTestDatabase();
  const manualCtx = createRepoContext(local.db);
  try {
    const { bank, credit } = await runUnitOfWork(manualCtx, async (uow) => {
      const account = await uow.accounts.create({ name: "Synthetic dividend bank", type: "bank", balanceMinor: 12_000 });
      const credit = await uow.transactions.create({
        type: "income", amountMinor: 870, accountId: account.id,
        localDate: "2026-04-07", occurredAt: startOfLocalDayInstant("2026-04-07"),
        note: "Already booked", isSplit: false, isLendingRepayment: false,
        isCardPaymentSettlement: false,
      });
      return { bank: (await uow.accounts.get(account.id))!, credit };
    });
    const holding = approvalHolding({ accountId: bank.id });
    await local.db.investments.add(holding);
    await publishApprovalFixtures([
      { store: "accounts", id: bank.id, row: bank },
      { store: "transactions", id: credit.id, row: credit },
      { store: "investments", id: holding.id, row: holding },
    ]);
    const review = await financialReview([
      `${approvalSecurity} dividend gross INR 10.00 net INR 8.70 TDS INR 1.30 2026-04-07`,
    ]);
    const before = await downloadApprovalWorkspace();
    const request = (existingTransactionId: string) => approvalRequest(review, [{
      index: 0, investmentId: holding.id, approval: {
        kind: "dividend", grossAmountMinor: 1000, netAmountMinor: 870, withheldAmountMinor: 130,
        existingTransactionId,
      },
    }]);
    for (const otherId of [ctx.transactionId, ctx.foreignTransactionId, randomUUID()]) {
      expect(await decideFinancial(request(otherId))).toEqual([expect.objectContaining({ status: "failed" })]);
    }
    expect(await decideFinancial(approvalRequest(review, [{
      index: 0, investmentId: holding.id, approval: {
        kind: "dividend", grossAmountMinor: 1130, netAmountMinor: 1000, withheldAmountMinor: 130,
      },
    }]))).toEqual([expect.objectContaining({ status: "failed", message: expect.stringMatching(/respective amounts/) })]);
    expect((await downloadApprovalWorkspace()).checkpoint).toEqual(before.checkpoint);
    expect(await decideFinancial(request(credit.id))).toEqual([expect.objectContaining({ status: "applied" })]);
    expect(await decideFinancial(request(credit.id))).toEqual([expect.objectContaining({ status: "applied" })]);
    const lineId = review.lines[0]!.id;
    const manual = await recordInvestmentDistribution(manualCtx, {
      id: lineId, investmentId: holding.id, occurredOn: "2026-04-07",
      kind: "cashDividend", grossAmountMinor: 1000, netAmountMinor: 870, withheldAmountMinor: 130,
      proceeds: { kind: "linked", transactionId: credit.id, accountId: bank.id },
    });
    if (!manual.ok) throw Error(manual.error.message);
    const after = await downloadApprovalWorkspace();
    expect(after.checkpoint.revision).toBe(before.checkpoint.revision + 1);
    expect(after.workspace.backup.accounts).toEqual(before.workspace.backup.accounts);
    expect(after.workspace.backup.transactions).toHaveLength(before.workspace.backup.transactions.length);
    expect(after.workspace.backup.transactions.find(({ id }) => id === credit.id)).toEqual({
      ...await local.db.transactions.get(credit.id),
      updatedAt: expect.any(Number),
    });
    expect(after.workspace.backup.investments.find(({ id }) => id === holding.id)?.distributions).toEqual([
      { ...manual.value, sourceEvidence: `demat:${review.id}:${lineId}` },
    ]);
    expect((await investmentReview(review.id)).lines[0]).toMatchObject({
      decision: "applied", investmentId: holding.id, transactionId: credit.id,
    });
  } finally {
    await local.destroy();
  }
});

it("blocks exact staged-PDF evidence replay after manual source retention and preserves separately identified trades", async () => {
  const { rows } = await ctx.appPool.query(
    `SELECT current_user AS role, relforcerowsecurity AS forced, rolbypassrls AS bypass
     FROM pg_class JOIN pg_namespace n ON n.oid=relnamespace JOIN pg_roles ON rolname=current_user
     WHERE n.nspname='panam' AND relname='investment_review_lines'`,
  );
  expect(rows).toEqual([{ role: "panam_b1_app", forced: true, bypass: false }]);
  const holding = approvalHolding();
  await publishApprovalFixtures([{ store: "investments", id: holding.id, row: holding }]);
  const row = `${approvalSecurity} purchase 2026-02-18 quantity 1.125 price INR 80.125`;
  const first = await financialReview([`${row} trade id BR123456`, `${row} trade id BR123457`]);
  const request = (review: InvestmentImportView, index: number) => approvalRequest(review, [{
    index, investmentId: holding.id, approval: historicalPurchase,
  }]);
  expect(await decideFinancial(request(first, 0))).toEqual([expect.objectContaining({ status: "applied" })]);
  expect(await decideFinancial(request(first, 1))).toEqual([expect.objectContaining({ status: "applied" })]);
  expect((await ctx.one.request(`${INV}/decide`, post({ id: first.id, operation: "delete-source" }))).status).toBe(200);
  expect((await investmentReview(first.id)).lines[0]?.extracted.sourceText).toBe("");
  const staged = await financialReview([`${row} trade id BR123456`], undefined, true);
  expect(staged.sha256).not.toBe(first.sha256);
  const before = await downloadApprovalWorkspace();
  expect(await decideFinancial(request(staged, 0))).toEqual([
    expect.objectContaining({ status: "failed", message: expect.stringMatching(/already been approved/) }),
  ]);
  const after = await downloadApprovalWorkspace();
  expect(after.checkpoint).toEqual(before.checkpoint);
  const imported = after.workspace.backup.investments.find(({ id }) => id === holding.id)!;
  expect(imported.acquisition?.lots.map(({ id }) => id)).toEqual(first.lines.map(({ id }) => id));
});

it("links booked fee and tax debits once, preserves aggregates, and restores imported payment provenance", async () => {
  const local = await createTestDatabase();
  const restored = await createTestDatabase();
  const cache = new PanamDatabase(cloudWorkspaceName(ctx.one.ownerId));
  try {
    const { bank, card, fee, tax, contribution, wrongAccount, grossCredit, wrongAmount } =
      await runUnitOfWork(createRepoContext(local.db), async (uow) => {
        const bank = await uow.accounts.create({ name: "Synthetic cash account", type: "bank", balanceMinor: 40_000 });
        const card = await uow.accounts.create({ name: "Synthetic credit card", type: "creditCard", balanceMinor: 0 });
        const booked = (type: "income" | "expense" | "taxAndFee", amountMinor: number, accountId = bank.id) =>
          uow.transactions.create({
            localDate: "2026-05-17", occurredAt: startOfLocalDayInstant("2026-05-17"),
            type, amountMinor, accountId, note: "Already booked", isSplit: false,
            isLendingRepayment: false, isCardPaymentSettlement: false,
          });
        const fee = await booked("expense", 221);
        const tax = await booked("taxAndFee", 345);
        const contribution = await booked("expense", 221);
        const wrongAccount = await booked("expense", 221, card.id);
        const grossCredit = await booked("income", 221);
        const wrongAmount = await booked("expense", 222);
        return {
          bank: (await uow.accounts.get(bank.id))!, card: (await uow.accounts.get(card.id))!,
          fee, tax, contribution, wrongAccount, grossCredit, wrongAmount,
        };
      });
    const holding = approvalHolding();
    const fundedHolding = approvalHolding({ amountMinor: 221, linkedTransactionId: contribution.id });
    await publishApprovalFixtures([
      ...[bank, card].map((row) => ({ store: "accounts", id: row.id, row })),
      ...[fee, tax, contribution, wrongAccount, grossCredit, wrongAmount].map((row) => ({ store: "transactions", id: row.id, row })),
      ...[holding, fundedHolding].map((row) => ({ store: "investments", id: row.id, row })),
    ]);
    const before = await downloadApprovalWorkspace();
    await hydrateWorkspace(ctx.one.ownerId, before.workspace, before.initialDigest, before.checkpoint);
    const review = await financialReview([
      `${approvalSecurity} fee INR 2.21 2026-05-17`,
      `${approvalSecurity} tax INR 3.45 2026-05-17`,
      `${approvalSecurity} brokerage INR 2.21 2026-05-17`,
    ]);
    const request = (existingTransactionId: string, index = 0) =>
      approvalRequest(review, [{ index, investmentId: holding.id, approval: {
        kind: index === 1 ? "tax" : "charge",
        grossAmountMinor: index === 1 ? 345 : 221, netAmountMinor: index === 1 ? 345 : 221,
        existingTransactionId,
      } }]);
    for (const tx of [contribution, wrongAccount, grossCredit, wrongAmount]) {
      expect(await decideFinancial(request(tx.id))).toEqual([expect.objectContaining({ status: "failed" })]);
    }
    expect((await downloadApprovalWorkspace()).checkpoint).toEqual(before.checkpoint);
    const outcomes = (await Promise.all([
      decideFinancial(request(fee.id)),
      decideFinancial(request(fee.id, 2), ctx.two),
    ])).flat();
    expect(outcomes.map(({ status }) => status).sort()).toEqual(["applied", "failed"]);
    expect(await decideFinancial(request(tax.id, 1))).toEqual([expect.objectContaining({ status: "applied" })]);
    const after = await downloadApprovalWorkspace();
    expect(after.checkpoint.revision).toBe(before.checkpoint.revision + 2);
    expect(after.workspace.backup.accounts).toEqual(before.workspace.backup.accounts);
    expect(flowTotals(after.workspace.backup.transactions)).toEqual(flowTotals(before.workspace.backup.transactions));
    expect(netWorthBreakdown(after.workspace.backup.accounts)).toEqual(netWorthBreakdown(before.workspace.backup.accounts));
    const inclusive = (b: typeof after.workspace.backup) =>
      investmentInclusiveNetWorth(b.accounts, b.investments, "2026-12-01");
    expect(inclusive(after.workspace.backup)).toEqual(inclusive(before.workspace.backup));
    const holdingAfter = after.workspace.backup.investments.find(({ id }) => id === holding.id)!;
    expect(investedValueMinor(holdingAfter, [])).toBe(0);
    expect(holdingAfter.distributions?.map(({ proceeds }) => proceeds.transactionId).sort()).toEqual([fee.id, tax.id].sort());
    const reviewed = await investmentReview(review.id);
    expect(reviewed.lines.flatMap(({ transactionId }) => transactionId ? [transactionId] : []).sort()).toEqual([fee.id, tax.id].sort());
    expect(await syncWorkspace(createRepoContext(cache), ctx.one.ownerId, new AbortController().signal, ctx.two)).toBe("synced");
    expect(await cache.investments.get(holding.id)).toEqual(holdingAfter);
    const backup = await exportV2Backup(cache);
    expect((await restoreBackup(restored.db, backup)).ok).toBe(true);
    expect(await restored.db.investments.toArray()).toEqual(await cache.investments.toArray());
    expect(await restored.db.transactions.toArray()).toEqual(await cache.transactions.toArray());
    expect(await restored.db.accounts.toArray()).toEqual(await cache.accounts.toArray());
    expect(await restored.db.settings.get("app")).toEqual({ ...await cache.settings.get("app"), updatedAt: expect.any(Number) });
    expect(flowTotals(await restored.db.transactions.toArray())).toEqual(flowTotals(after.workspace.backup.transactions));
    const restoredSettings = await restored.db.settings.get("app");
    expect(restoredSettings?.accountMappings).toHaveLength(1);
    expect(restoredSettings?.paymentMappings).toHaveLength(1);
    const envelope = JSON.parse(backup);
    for (const excluded of ["commandReceipts", "investmentImports", "investmentReviewLines", "secrets"])
      expect(envelope).not.toHaveProperty(excluded);
    await expect(exportV1Backup(restored.db)).rejects.toThrow(/V1 export/);
  } finally {
    await cache.delete();
    await restored.destroy();
    await local.destroy();
  }
});

it("serializes competing imported disposals and confirms remaining and realized FIFO value against a dated valuation", async () => {
  const holding = approvalHolding();
  await publishApprovalFixtures([{ store: "investments", id: holding.id, row: holding }]);
  const review = await financialReview([
    `${approvalSecurity} purchase 2026-02-01 quantity 1 price INR 80.00`,
    `${approvalSecurity} purchase 2026-02-02 quantity 2 price INR 100.00`,
    `${approvalSecurity} sale 2026-03-01 quantity 2 price INR 120.00 trade id A101`,
    `${approvalSecurity} sale 2026-03-01 quantity 2 price INR 120.00 trade id A102`,
    `${approvalSecurity} sale 2026-05-01 quantity 1 price INR 120.00`,
  ]);
  const request = (index: number, approval: InvestmentApproval) =>
    approvalRequest(review, [{ index, investmentId: holding.id, approval }]);
  const sale: InvestmentApproval = { kind: "sale", chargesComplete: true, directCharges: [] };
  const baseline = await downloadApprovalWorkspace();
  for (const index of [0, 1]) {
    expect(await decideFinancial(request(index, { kind: "purchase", directCharges: { complete: true, items: [] } }))).toEqual([
      expect.objectContaining({ status: "applied" }),
    ]);
  }
  const outcomes = (await Promise.all([
    decideFinancial(request(2, sale)),
    decideFinancial(request(3, sale), ctx.two),
  ])).flat();
  expect(outcomes.map(({ status }) => status).sort()).toEqual(["applied", "failed"]);
  const observed = await downloadApprovalWorkspace();
  const half = observed.workspace.backup.investments.find(({ id }) => id === holding.id)!;
  expect(investmentPosition(half, "2026-04-01")).toMatchObject({
    ok: true, value: { quantity: "1", remainingCostMinor: 10000, knownRealizedGainMinor: 6000 },
  });

  async function approveValuation(sourceLine: string) {
    const { id, unlocked } = await uploadAndUnlock(ctx.one.request, investmentPdf([sourceLine]));
    const { candidates } = extractInvestmentDocument(unlocked.text!);
    expect(candidates).toHaveLength(1);
    expect((await ctx.one.request(`${INV}/extract`, post({ id, revision: id, candidates }))).status).toBe(200);
    const valuation = await investmentReview(id);
    const lineId = valuation.lines[0]!.id;
    return decideFinancial(post({
      operation: "approve", id, revision: valuation.revision, confirmed: true,
      selected: [lineId], investmentMapping: { [lineId]: holding.id },
    }));
  }
  expect(await approveValuation(`${approvalSecurity} quantity 1 invested INR 100.00 2026-04-01`))
    .toEqual([expect.objectContaining({ status: "failed", message: expect.stringMatching(/market value/) })]);
  expect(await approveValuation(`${approvalSecurity} market value INR 115.00 2026-04-01`))
    .toEqual([expect.objectContaining({ status: "applied" })]);
  const valued = await downloadApprovalWorkspace();
  const marked = valued.workspace.backup.investments.find(({ id: holdingId }) => holdingId === holding.id)!;
  expect(investmentReturns(marked, [], "2026-04-01")).toMatchObject({
    investedMinor: 10000, currentValueMinor: 11500, absoluteReturnMinor: 1500,
  });
  const inclusive = (b: typeof valued.workspace.backup) =>
    investmentInclusiveNetWorth(b.accounts, b.investments, "2026-04-01");
  expect(inclusive(valued.workspace.backup).investmentInclusiveMinor -
    inclusive(observed.workspace.backup).investmentInclusiveMinor).toBe(11500);
  expect(await approveValuation(`${approvalSecurity} market value INR 117.00 2026-04-01`))
    .toEqual([expect.objectContaining({ status: "applied" })]);
  const conflicted = await downloadApprovalWorkspace();
  const conflict = conflicted.workspace.backup.investments.find(({ id }) => id === holding.id)!;
  expect(conflict.currentValueMinor).toBe(11500);
  expect(valuationConflictState(conflict, "2026-04-01")).toMatchObject({
    kind: "unresolved", conflictingAmounts: [11500, 11700],
  });
  expect(inclusive(conflicted.workspace.backup).conflictingValuation).toBe(true);
  expect(await decideFinancial(request(4, sale))).toEqual([
    expect.objectContaining({ status: "applied" }),
  ]);
  const after = await downloadApprovalWorkspace();
  const closed = after.workspace.backup.investments.find(({ id: holdingId }) => holdingId === holding.id)!;
  expect(investmentPosition(closed, "2026-05-02")).toMatchObject({
    ok: true, value: { quantity: "0", remainingCostMinor: 0, knownRealizedGainMinor: 8000 },
  });
  expect(investmentReturns(closed, [], "2026-05-02")).toBeNull();
  expect(after.workspace.backup.accounts).toEqual(baseline.workspace.backup.accounts);
  expect(after.workspace.backup.transactions).toEqual(baseline.workspace.backup.transactions);
  expect(after.workspace.backup.investmentOccurrences).toEqual(baseline.workspace.backup.investmentOccurrences);
});
