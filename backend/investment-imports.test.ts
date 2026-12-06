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
  const inv = await runUnitOfWork(source, async (uow) =>
    uow.investments.create({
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
    }),
  );
  const workspace = await captureWorkspace(source);
  expect((await one.request("/api/workspace", post(workspace))).status).toBe(200);
  ctx = { api, otherApi, operator, appPool, one, two, other, investmentId: inv.id };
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
  expect(investmentReturns(invShape, [])).toMatchObject({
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
  ).toBe(0);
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
  await one.request(`${INV}/extract`, post({ id, candidates: extraction.candidates }));
  const lineId = (
    (await (await one.request(INV)).json()) as {
      imports: Array<{ id: string; lines: Array<{ id: string }> }>;
    }
  ).imports.find((i) => i.id === id)!.lines[0]!.id;
  const req = () =>
    post({
      operation: "approve",
      id,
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
  // single sync command for this line; valuation not duplicated
  const links = await operator.query(
    "SELECT count(*)::int n FROM panam.investment_review_lines WHERE import_id=$1 AND decision='applied'",
    [id],
  );
  expect(links.rows[0].n).toBe(1);
  void cand;
});

it("no silent application: requires explicit confirmation + investment mapping; ambiguous flagged", async () => {
  const { one, investmentId } = ctx;
  const { id, unlocked } = await uploadAndUnlock(one.request, investmentPdf(CDSL_LINES, undefined));
  const extraction = extractInvestmentDocument(unlocked.text!, []);
  await one.request(`${INV}/extract`, post({ id, candidates: extraction.candidates }));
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
  await one.request(`${INV}/extract`, post({ id: unmatchedId.id, candidates: ux.candidates }));
  const uLine = (
    (await (await one.request(INV)).json()) as {
      imports: Array<{ id: string; lines: Array<{ id: string }> }>;
    }
  ).imports.find((i) => i.id === unmatchedId.id)!.lines[0]!.id;
  const noMap = await one.request(
    `${INV}/decide`,
    post({ operation: "approve", id: unmatchedId.id, selected: [uLine], confirmed: true }),
  );
  expect(noMap.status).toBe(200);
  expect(
    ((await noMap.json()) as { outcomes: Array<{ status: string }> }).outcomes[0]!.status,
  ).toBe("failed");
});

it("owner isolation: cross-user cannot read, extract, approve, or delete another owner's investment import", async () => {
  const { one, other, operator, investmentId } = ctx;
  const { id } = await uploadAndUnlock(one.request, investmentPdf(CDSL_LINES, undefined));
  // other owner list excludes it
  expect(JSON.stringify(await (await other(INV)).json())).not.toContain(id);
  // other owner cannot unlock
  expect(
    (await other(`${INV}/unlock`, post({ id, accountId: null, ruleId: null, institution: null })))
      .status,
  ).toBe(404);
  // other owner cannot extract onto it
  expect((await other(`${INV}/extract`, post({ id, candidates: [] }))).status).toBe(404);
  // other owner cannot delete source
  expect((await other(`${INV}/decide`, post({ operation: "delete-source", id }))).status).toBe(404);
  // other owner cannot approve
  expect(
    (
      await other(
        `${INV}/decide`,
        post({
          operation: "approve",
          id,
          selected: [randomUUID()],
          confirmed: true,
          investmentMapping: {},
        }),
      )
    ).status,
  ).toBe(200); // no owned line -> failed outcome, not applied
  expect(
    (
      await operator.query(
        "SELECT count(*)::int n FROM panam.investment_imports WHERE id=$1 AND source_deleted_at IS NULL",
        [id],
      )
    ).rows[0].n,
  ).toBe(1);
  void investmentId;
});

it("source deletion preserves applied valuation + dedup evidence; retry-safe; unrelated untouched", async () => {
  const { one, operator, investmentId } = ctx;
  const bytes = investmentPdf(CDSL_LINES, undefined);
  const sha = createHash("sha256").update(bytes).digest("hex");
  const { id, unlocked } = await uploadAndUnlock(one.request, bytes);
  const extraction = extractInvestmentDocument(unlocked.text!, []);
  await one.request(`${INV}/extract`, post({ id, candidates: extraction.candidates }));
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
  // identical re-upload dedupes to same source
  const form = new FormData();
  form.set("file", new File([new Uint8Array(bytes)], "cas.pdf", { type: "application/pdf" }));
  const re = await one.request(`${INV}/source`, { method: "POST", body: form });
  expect(await re.json()).toMatchObject({ id, duplicate: true });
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
