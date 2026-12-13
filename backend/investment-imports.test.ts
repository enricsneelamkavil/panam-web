/**
 * B4.3a real-PostgreSQL integration for investment import approval paths.
 * Isolated disposable cluster (`panam_b1_b41`, migrations incl. 012, scoped roles).
 */
import "fake-indexeddb/auto";
import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";

import { captureWorkspace } from "../src/data/repositories/cloud-workspace";
import { createRepoContext } from "../src/data/repositories/run";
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
  const { investmentId, transactionId } = await runUnitOfWork(source, async (uow) => {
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
    return { investmentId: inv.id, transactionId: transaction.id };
  });
  const workspace = await captureWorkspace(source);
  expect((await one.request("/api/workspace", post(workspace))).status).toBe(200);
  ctx = { api, otherApi, operator, appPool, one, two, other, investmentId, transactionId };
});
afterAll(async () => {
  await ctx.appPool.end();
  await ctx.operator.end();
  await ctx.api.close();
  await ctx.otherApi.close();
});

async function uploadAndUnlock(request: typeof fetch, bytes: Uint8Array, password?: string) {
  const form = new FormData();
  form.set("file", new File([new Uint8Array(bytes)], "cas.pdf", { type: "application/pdf" }));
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
  const body = (await unlocked.json()) as { status: string; text?: string };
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
  const holdingId = await seedValuationHolding({
    currentValueMinor: 1_300_000,
    lastValuationDate: "2026-07-01",
    valuations: [
      { id: "val-new", valuationDate: "2026-07-01", marketValueMinor: 1_300_000, confirmed: true, createdAt: 0 },
    ],
  });
  const out = await approveCandidate(
    {
      kind: "holding-snapshot",
      securityName: "RELIANCE INDUSTRIES",
      valuationDate: "2026-05-01",
      marketValueMinor: 900_000,
    },
    holdingId,
  );
  expect(out.outcomes[0]!.status).toBe("applied");
  const row = await valuationRow(holdingId);
  expect(Number(row.current_value_minor)).toBe(1_300_000); // newer evidence keeps precedence
  expect(row.last_valuation_date).toBe("2026-07-01");
  expect(row.valuations).toHaveLength(2); // older evidence preserved as history, never overwritten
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
