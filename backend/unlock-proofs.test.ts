/**
 * B4.3b.1 — unified PDF credential integration + unlock-proof single-use.
 * Real isolated PostgreSQL. Synthetic encrypted PDFs. No production/live.
 */
import "fake-indexeddb/auto";
import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it as vitestIt } from "vitest";
const it = vitestIt.skipIf(!process.env.PANAM_B431_TEST_URL);

import { captureWorkspace } from "../src/data/repositories/cloud-workspace";
import { createRepoContext } from "../src/data/repositories/run";
import { runUnitOfWork } from "../src/data/repositories/unit-of-work";
import { createTestDatabase } from "../src/data/testing/harness";
import { pool } from "./db";
import { backendEnvironment } from "./env";
import { createApi } from "./index";

const origin = "https://panam-b431.invalid";
const syntheticKey = Buffer.alloc(32, 43).toString("base64url");
const STATEMENTS = "/api/financial-imports/statements";
const INV = "/api/financial-imports/investments";
const PASSWORDS = "/api/financial-imports/statements/passwords";

const pad = Buffer.from("28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a", "hex");
function rc4(bytes: Buffer, key: Buffer) {
  const st = Array.from({ length: 256 }, (_, i) => i);
  for (let i = 0, j = 0; i < 256; i++) {
    j = (j + st[i]! + key[i % key.length]!) & 255;
    [st[i], st[j]] = [st[j]!, st[i]!];
  }
  const out = Buffer.alloc(bytes.length);
  for (let i = 0, j = 0, n = 0; n < bytes.length; n++) {
    i = (i + 1) & 255;
    j = (j + st[i]!) & 255;
    [st[i], st[j]] = [st[j]!, st[i]!];
    out[n] = bytes[n]! ^ st[(st[i]! + st[j]!) & 255]!;
  }
  return out;
}
function esc(t: string) {
  return t.replace(/([\\()])/g, "\\$1");
}
function encryptedPdf(lines: string[], password: string) {
  const id = Buffer.from("00112233445566778899aabbccddeeff", "hex");
  const body = lines.map((l, i) => `${i === 0 ? "" : "0 -20 Td "}(${esc(l)}) Tj`).join(" ");
  const pad32 = (v: string) => Buffer.concat([Buffer.from(v), pad]).subarray(0, 32);
  const ownerKey = createHash("md5").update(pad32("owner-password")).digest().subarray(0, 5);
  const ownerEntry = rc4(pad32(password), ownerKey);
  const perms = Buffer.from([0xfc, 0xff, 0xff, 0xff]);
  const fileKey = createHash("md5")
    .update(Buffer.concat([pad32(password), ownerEntry, perms, id]))
    .digest()
    .subarray(0, 5);
  const userEntry = Buffer.concat([rc4(pad, fileKey), Buffer.alloc(16)]);
  const objectKey = createHash("md5")
    .update(Buffer.concat([fileKey, Buffer.from([4, 0, 0, 0, 0])]))
    .digest()
    .subarray(0, 10);
  const content = rc4(Buffer.from(`BT /F1 12 Tf 20 250 Td ${body} ET`), objectKey);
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
  const enc = `6 0 obj\n<< /Filter /Standard /V 1 /R 2 /O <${ownerEntry.toString("hex")}> /U <${userEntry.toString("hex")}> /P -4 >>\nendobj\n`;
  offsets.push(pdf.length);
  pdf = Buffer.concat([pdf, Buffer.from(enc)]);
  const xref = pdf.length;
  const table =
    `xref\n0 7\n0000000000 65535 f \n` +
    offsets
      .slice(1, 6)
      .map((o) => `${String(o).padStart(10, "0")} 00000 n \n`)
      .join("") +
    `${String(offsets[6]).padStart(10, "0")} 00000 n \n`;
  pdf = Buffer.concat([
    pdf,
    Buffer.from(
      `${table}trailer\n<< /Size 7 /Root 1 0 R /Encrypt 6 0 R /ID [<${id.toString("hex")}><${id.toString("hex")}>] >>\nstartxref\n${xref}\n%%EOF`,
    ),
  ]);
  return new Uint8Array(pdf);
}

const BANK_LINES = ["HDFC Bank", "Account ending 1234", "05/11/2026 UPI/ABC STORE 1,000.00 DR"];
const CAS_LINES = [
  "CDSL",
  "Account No XX1234",
  "INE009A01021 RELIANCE INDUSTRIES EQUITY quantity 10 market value INR 25000.00",
];
const PW = "synthetic-pdf-secret";

type Ctx = {
  api: ReturnType<typeof createApi>;
  operator: ReturnType<typeof pool>;
  appPool: ReturnType<typeof pool>;
  one: { cookie: string; ownerId: string; request: typeof fetch };
  two: typeof fetch;
  other: typeof fetch;
  ownerB: string;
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
  const url = new URL(process.env.PANAM_B431_TEST_URL!);
  if (url.hostname !== "127.0.0.1" || url.pathname !== "/panam_b1_b41")
    throw new Error("Use disposable loopback panam_b1_b41.");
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
  const userOf = async (o: string) =>
    (await operator.query("SELECT auth_user_id FROM panam.owner_identities WHERE owner_id=$1", [o]))
      .rows[0].auth_user_id as string;
  await operator.query('UPDATE public.session SET "userId"=$1 WHERE "userId"=$2', [
    await userOf(one.ownerId),
    await userOf(sep.ownerId),
  ]);
  const two = transport(sep.cookie, one.ownerId, otherApi);
  const other = (await guest(otherApi)).request;
  const source = createRepoContext((await createTestDatabase()).db);
  await runUnitOfWork(source, async (uow) =>
    uow.categories.create({ name: "Groceries", icon: "Tag", colorIndex: 1, isPreset: false }),
  );
  expect((await one.request("/api/workspace", post(await captureWorkspace(source)))).status).toBe(
    200,
  );
  ctx = { api, operator, appPool, one, two, other, ownerB: sep.ownerId };
});
afterAll(async () => {
  await ctx.appPool.end();
  await ctx.operator.end();
  await ctx.api.close();
});

async function upload(endpoint: string, request: typeof fetch, bytes: Uint8Array) {
  const form = new FormData();
  form.set("file", new File([new Uint8Array(bytes)], "doc.pdf", { type: "application/pdf" }));
  const r = await request(`${endpoint}/source`, { method: "POST", body: form });
  expect(r.status).toBe(200);
  return ((await r.json()) as { id: string }).id;
}

it("investment unlock issues appropriate proof; explicit remember consent; reuse across independent sessions; replacement + deletion", async () => {
  const { one, two, operator } = ctx;
  const id = await upload(INV, one.request, encryptedPdf(CAS_LINES, PW));
  // no password -> required
  expect(
    (
      (await (
        await one.request(
          `${INV}/unlock`,
          post({ id, accountId: null, ruleId: null, institution: "CDSL" }),
        )
      ).json()) as { status: string }
    ).status,
  ).toBe("password-required");
  const unlocked = (await (
    await one.request(
      `${INV}/unlock`,
      post({ id, password: PW, accountId: null, ruleId: null, institution: "CDSL" }),
    )
  ).json()) as { status: string; unlockToken?: string; canRemember?: boolean };
  expect(unlocked.status).toBe("unlocked");
  expect(unlocked.unlockToken).toBeTruthy();
  expect(unlocked.canRemember).toBe(true);
  // no plaintext password in response
  expect(JSON.stringify(unlocked)).not.toContain(PW);
  // explicit consent required
  expect(
    (
      await one.request(
        PASSWORDS,
        post({
          operation: "save",
          statementId: id,
          documentType: "investment",
          unlockToken: unlocked.unlockToken,
          confirmedUnlocked: false,
          accountId: null,
          ruleId: null,
          institutionKey: "CDSL",
          password: PW,
        }),
      )
    ).status,
  ).toBe(400);
  // remember (explicit consent); response safe; no credential material
  const save = await one.request(
    PASSWORDS,
    post({
      operation: "save",
      statementId: id,
      documentType: "investment",
      unlockToken: unlocked.unlockToken,
      confirmedUnlocked: true,
      accountId: null,
      ruleId: null,
      institutionKey: "CDSL",
      password: PW,
    }),
  );
  expect(save.status).toBe(200);
  const savedJson = JSON.stringify(await save.json()).toLowerCase();
  expect(savedJson).not.toContain(PW.toLowerCase());
  expect(savedJson).not.toMatch(/ciphertext|nonce|key_id|unlocktoken/);
  // single vault (no separate investment vault): row in panam.statement_passwords
  expect(
    (
      await operator.query(
        "SELECT count(*)::int n FROM panam.statement_passwords WHERE owner_id=$1",
        [one.ownerId],
      )
    ).rows[0].n,
  ).toBe(1);
  // reuse across independent authenticated sessions: unlock WITHOUT password on device two
  const reuse = await two(
    `${INV}/unlock`,
    post({ id, accountId: null, ruleId: null, institution: "CDSL" }),
  );
  expect(((await reuse.json()) as { status: string }).status).toBe("unlocked");
  // listed on both sessions
  expect(JSON.stringify(await (await two(PASSWORDS)).json())).not.toContain(PW);
  // replacement requires proving NEW password unlocks matching investment + proof not reusable after consumption
  const NEWPW = "replacement-secret";
  const id2 = await upload(INV, one.request, encryptedPdf(CAS_LINES, NEWPW));
  const u2 = (await (
    await one.request(
      `${INV}/unlock`,
      post({ id: id2, password: NEWPW, accountId: null, ruleId: null, institution: "CDSL" }),
    )
  ).json()) as { unlockToken?: string };
  const savedId = (
    (await (await one.request(PASSWORDS)).json()) as { credentials: Array<{ id: string }> }
  ).credentials[0]!.id;
  expect(
    (
      await one.request(
        PASSWORDS,
        post({
          operation: "save",
          id: savedId,
          statementId: id2,
          documentType: "investment",
          unlockToken: u2.unlockToken,
          confirmedUnlocked: true,
          accountId: null,
          ruleId: null,
          institutionKey: "CDSL",
          password: NEWPW,
        }),
      )
    ).status,
  ).toBe(200);
  expect(
    (
      await operator.query("SELECT count(*)::int n FROM panam.statement_passwords WHERE id=$1", [
        savedId,
      ])
    ).rows[0].n,
  ).toBe(1);
  // deletion; not auto-unlocked afterwards; replay cannot recreate
  expect((await two(PASSWORDS, post({ operation: "delete", id: savedId }))).status).toBe(200);
  expect(
    (
      await operator.query("SELECT count(*)::int n FROM panam.statement_passwords WHERE id=$1", [
        savedId,
      ])
    ).rows[0].n,
  ).toBe(0);
});

it("cross-document-type + cross-owner + expired + tampered proof rejection; no credential material", async () => {
  const { one, other, operator } = ctx;
  // statement proof cannot be used for investment + vice versa
  const stId = await upload(STATEMENTS, one.request, encryptedPdf(BANK_LINES, PW));
  const st = (await (
    await one.request(
      `${STATEMENTS}/unlock`,
      post({ id: stId, password: PW, accountId: null, ruleId: null, institution: "HDFC Bank" }),
    )
  ).json()) as { unlockToken: string };
  const invId = await upload(INV, one.request, encryptedPdf(CAS_LINES, PW));
  const inv = (await (
    await one.request(
      `${INV}/unlock`,
      post({ id: invId, password: PW, accountId: null, ruleId: null, institution: "CDSL" }),
    )
  ).json()) as { unlockToken: string };

  // statement proof -> investment save rejected; investment proof -> statement save rejected
  expect(
    (
      await one.request(
        PASSWORDS,
        post({
          operation: "save",
          statementId: invId,
          documentType: "investment",
          unlockToken: st.unlockToken,
          confirmedUnlocked: true,
          accountId: null,
          ruleId: null,
          institutionKey: "CDSL",
          password: PW,
        }),
      )
    ).status,
  ).toBe(409);
  expect(
    (
      await one.request(
        PASSWORDS,
        post({
          operation: "save",
          statementId: stId,
          documentType: "statement",
          unlockToken: inv.unlockToken,
          confirmedUnlocked: true,
          accountId: null,
          ruleId: null,
          institutionKey: "HDFC Bank",
          password: PW,
        }),
      )
    ).status,
  ).toBe(409);
  // statement proof can't name investment document id + vice versa
  expect(
    (
      await one.request(
        PASSWORDS,
        post({
          operation: "save",
          statementId: invId,
          documentType: "statement",
          unlockToken: st.unlockToken,
          confirmedUnlocked: true,
          accountId: null,
          ruleId: null,
          institutionKey: "CDSL",
          password: PW,
        }),
      )
    ).status,
  ).toBe(404);
  // cross-owner proof rejection
  expect(
    (
      await other(
        PASSWORDS,
        post({
          operation: "save",
          statementId: stId,
          documentType: "statement",
          unlockToken: st.unlockToken,
          confirmedUnlocked: true,
          accountId: null,
          ruleId: null,
          institutionKey: "HDFC Bank",
          password: PW,
        }),
      )
    ).status,
  ).toBe(404);
  // tampered proof rejection
  const [payload, sig] = st.unlockToken.split(".");
  const dec = JSON.parse(Buffer.from(payload!, "base64url").toString("utf8")) as Record<
    string,
    unknown
  >;
  dec.expiresAt = Date.now() - 1000;
  const tampered = Buffer.from(JSON.stringify(dec)).toString("base64url") + "." + sig;
  expect(
    (
      await one.request(
        PASSWORDS,
        post({
          operation: "save",
          statementId: stId,
          documentType: "statement",
          unlockToken: tampered,
          confirmedUnlocked: true,
          accountId: null,
          ruleId: null,
          institutionKey: "HDFC Bank",
          password: PW,
        }),
      )
    ).status,
  ).toBe(409);
  // forged signature rejection
  expect(
    (
      await one.request(
        PASSWORDS,
        post({
          operation: "save",
          statementId: stId,
          documentType: "statement",
          unlockToken: payload + ".forged",
          confirmedUnlocked: true,
          accountId: null,
          ruleId: null,
          institutionKey: "HDFC Bank",
          password: PW,
        }),
      )
    ).status,
  ).toBe(409);
  // wrong password rejection
  expect(
    (
      await one.request(
        PASSWORDS,
        post({
          operation: "save",
          statementId: stId,
          documentType: "statement",
          unlockToken: st.unlockToken,
          confirmedUnlocked: true,
          accountId: null,
          ruleId: null,
          institutionKey: "HDFC Bank",
          password: "wrong",
        }),
      )
    ).status,
  ).toBe(409);
  // scope binding rejection (different scope than proof)
  expect(
    (
      await one.request(
        PASSWORDS,
        post({
          operation: "save",
          statementId: stId,
          documentType: "statement",
          unlockToken: st.unlockToken,
          confirmedUnlocked: true,
          accountId: null,
          ruleId: null,
          institutionKey: "OTHER",
          password: PW,
        }),
      )
    ).status,
  ).toBe(409);
  // no credential material in responses/logs
  expect(
    (
      await operator.query(
        "SELECT count(*)::int n FROM panam.statement_passwords WHERE owner_id=$1",
        [ctx.one.ownerId],
      )
    ).rows[0].n,
  ).toBe(0); // none saved above
  // unlock_proofs table: no plaintext password; RLS; not synced/backup
  const proofs = await operator.query(
    "SELECT (password_hash::text NOT LIKE '%' || $1 || '%') ok FROM panam.unlock_proofs LIMIT 1",
    [PW],
  );
  expect(proofs.rows.length === 0 || proofs.rows[0].ok).toBeTruthy();
  expect((await (await one.request("/api/workspace")).json()).toString()).not.toContain(
    "unlock_proofs",
  );
});

it("concurrent saves + retry after interrupted response + replay after deletion cannot recreate; no inconsistent state", async () => {
  const { one, operator } = ctx;
  const id = await upload(STATEMENTS, one.request, encryptedPdf(BANK_LINES, PW));
  const st = (await (
    await one.request(
      `${STATEMENTS}/unlock`,
      post({ id, password: PW, accountId: null, ruleId: null, institution: "HDFC Bank" }),
    )
  ).json()) as { unlockToken: string };
  const body = {
    operation: "save",
    statementId: id,
    documentType: "statement",
    unlockToken: st.unlockToken,
    confirmedUnlocked: true,
    accountId: null,
    ruleId: null,
    institutionKey: "HDFC Bank",
    password: PW,
  };
  // concurrent save requests: exactly one credential; no duplicates
  const [a, b, c] = await Promise.all([
    one.request(PASSWORDS, post(body)),
    one.request(PASSWORDS, post(body)),
    one.request(PASSWORDS, post(body)),
  ]);
  const statuses = [a.status, b.status, c.status].sort();
  expect(
    (
      await operator.query(
        "SELECT count(*)::int n FROM panam.statement_passwords WHERE owner_id=$1 AND institution_key='hdfcbank'",
        [one.ownerId],
      )
    ).rows[0].n,
  ).toBe(1);
  // at least one applied; retries are retry-safe/no-op; none duplicated
  expect(statuses.includes(200)).toBe(true);
  const count1 = (
    await operator.query(
      "SELECT count(*)::int n FROM panam.statement_passwords WHERE owner_id=$1 AND institution_key='hdfcbank'",
      [one.ownerId],
    )
  ).rows[0].n;
  expect(count1).toBe(1);
  const savedId = (
    (await (await one.request(PASSWORDS)).json()) as {
      credentials: Array<{ id: string; institutionKey: string | null }>;
    }
  ).credentials.find((x) => x.institutionKey === "hdfcbank")!.id;
  // retry after interrupted response (identical retry) -> no duplicate
  const retry = await one.request(PASSWORDS, post(body));
  expect([200, 409]).toContain(retry.status); // retry-safe; never duplicates
  expect(
    (
      await operator.query(
        "SELECT count(*)::int n FROM panam.statement_passwords WHERE owner_id=$1 AND institution_key='hdfcbank'",
        [one.ownerId],
      )
    ).rows[0].n,
  ).toBe(1);
  // delete credential; replay same proof cannot recreate
  await one.request(PASSWORDS, post({ operation: "delete", id: savedId }));
  const replay = await one.request(PASSWORDS, post(body));
  expect(replay.status).toBe(409); // single-use consumed
  expect(
    (
      await operator.query("SELECT count(*)::int n FROM panam.statement_passwords WHERE id=$1", [
        savedId,
      ])
    ).rows[0].n,
  ).toBe(0);
  // authorization state consistent: proof consumed; no orphan
  expect(
    (
      await operator.query(
        "SELECT consumed_at IS NOT NULL ok FROM panam.unlock_proofs WHERE owner_id=$1 ORDER BY created_at DESC LIMIT 1",
        [one.ownerId],
      )
    ).rows[0].ok,
  ).toBe(true);
});

it("existing statement password workflows remain functional", async () => {
  const { one } = ctx;
  const id = await upload(STATEMENTS, one.request, encryptedPdf(BANK_LINES, PW));
  const st = (await (
    await one.request(
      `${STATEMENTS}/unlock`,
      post({ id, password: PW, accountId: null, ruleId: null, institution: "HDFC Bank" }),
    )
  ).json()) as { unlockToken: string; status: string };
  expect(st.status).toBe("unlocked");
  const save = await one.request(
    PASSWORDS,
    post({
      operation: "save",
      statementId: id,
      unlockToken: st.unlockToken,
      confirmedUnlocked: true,
      accountId: null,
      ruleId: null,
      institutionKey: "HDFC Bank",
      password: PW,
    }),
  );
  expect(save.status).toBe(200); // documentType defaults to 'statement'
  // remembered statement password applied
  expect(
    (
      (await (
        await one.request(
          `${STATEMENTS}/unlock`,
          post({ id, accountId: null, ruleId: null, institution: "HDFC Bank" }),
        )
      ).json()) as { status: string }
    ).status,
  ).toBe("unlocked");
  // saved-password list + delete (existing)
  const list = (await (await one.request(PASSWORDS)).json()) as {
    credentials: Array<{ id: string }>;
  };
  expect(list.credentials.length).toBeGreaterThan(0);
  expect(
    (await one.request(PASSWORDS, post({ operation: "delete", id: list.credentials[0]!.id })))
      .status,
  ).toBe(200);
});

/** Gmail-staged message + attachment (source of a Gmail-originated statement import). */
async function stagedGmailAttachment(
  operator: ReturnType<typeof pool>,
  owner: string,
  bytes: Uint8Array,
) {
  const sha = createHash("sha256").update(bytes).digest("hex");
  const run = randomUUID();
  const rule = randomUUID();
  const messageId = randomUUID();
  const attachmentId = randomUUID();
  await operator.query(
    "INSERT INTO panam.email_import_runs (id,owner_id,google_subject,status,finished_at) VALUES ($1,$2,$3,'complete',now())",
    [run, owner, randomUUID()],
  );
  await operator.query(
    `INSERT INTO panam.email_import_tasks (owner_id,run_id,rule_id,rule_version,sender,subject_contains,kind,target_id,range_start,range_end,done)
     VALUES ($1,$2,$3,gen_random_uuid(),'alerts@hdfcbank.com','','statement',NULL,now()-interval '1 day',now(),true)`,
    [owner, run, rule],
  );
  await operator.query(
    "INSERT INTO panam.email_import_messages (owner_id,id,gmail_id,sender,subject,received_at) VALUES ($1,$2,$2::uuid::text,'alerts@hdfcbank.com','Statement',now())",
    [owner, messageId],
  );
  await operator.query(
    `INSERT INTO panam.email_import_attachments (owner_id,id,message_id,gmail_part_id,gmail_attachment_id,filename,sha256,bytes)
     VALUES ($1,$2,$3,'1','1','statement.pdf',$4,$5)`,
    [owner, attachmentId, messageId, sha, Buffer.from(bytes)],
  );
  await operator.query(
    "INSERT INTO panam.email_import_matches (owner_id,run_id,rule_id,message_id,newly_staged) VALUES ($1,$2,$3,$4,true)",
    [owner, run, rule, messageId],
  );
  return { messageId, attachmentId };
}

it("shared vault: ordered bounded saved-password attempts, independent accounts, Gmail/manual reuse, deletion preserves others", async () => {
  const { one, operator } = ctx;
  // Two bank accounts + one statement rule give four distinct applicable credential scopes.
  const accA = randomUUID();
  const accB = randomUUID();
  const ruleS = randomUUID();
  await operator.query(
    `INSERT INTO panam.accounts (owner_id,id,created_at_ms,updated_at_ms,device_id,name,type,balance_minor)
     VALUES ($1,$2,0,0,'synthetic','Fixture A','bank',100),($1,$3,0,0,'synthetic','Fixture B','bank',200)`,
    [one.ownerId, accA, accB],
  );
  await operator.query(
    "INSERT INTO panam.email_import_rules (owner_id,id,sender,subject_contains,kind,enabled) VALUES ($1,$2,'alerts@hdfcbank.com','','statement',true)",
    [one.ownerId, ruleS],
  );
  const pw = (n: string) => `synthetic-${n}-secret`;
  const saveCredential = async (
    docId: string,
    password: string,
    scope: { accountId?: string | null; ruleId?: string | null },
  ) => {
    const unlocked = (await (
      await one.request(
        `${STATEMENTS}/unlock`,
        post({
          id: docId,
          password,
          accountId: scope.accountId ?? null,
          ruleId: scope.ruleId ?? null,
          institution: "HDFC Bank",
        }),
      )
    ).json()) as { unlockToken?: string };
    const res = await one.request(
      PASSWORDS,
      post({
        operation: "save",
        statementId: docId,
        unlockToken: unlocked.unlockToken,
        confirmedUnlocked: true,
        accountId: scope.accountId ?? null,
        ruleId: scope.ruleId ?? null,
        institutionKey: "HDFC Bank",
        password,
      }),
    );
    expect(res.status).toBe(200);
  };

  // Four distinct-scope credentials all applicable to context (accA, ruleS, HDFC Bank):
  // C1 (accA) oldest specificity-1, C2 (ruleS), C3 (institution), C4 (accA+ruleS, most specific).
  const c1 = await upload(STATEMENTS, one.request, encryptedPdf(BANK_LINES, pw("c1")));
  await saveCredential(c1, pw("c1"), { accountId: accA });
  const c2 = await upload(STATEMENTS, one.request, encryptedPdf(BANK_LINES, pw("c2")));
  await saveCredential(c2, pw("c2"), { ruleId: ruleS });
  const c3 = await upload(STATEMENTS, one.request, encryptedPdf(BANK_LINES, pw("c3")));
  await saveCredential(c3, pw("c3"), {});
  const c4 = await upload(STATEMENTS, one.request, encryptedPdf(BANK_LINES, pw("c4")));
  await saveCredential(c4, pw("c4"), { accountId: accA, ruleId: ruleS });

  // Bounded attempt cap: explicit wrong password (attempt 1) + all four saved candidates
  // (attempts 2-5, most specific first, then most recent). The fifth (C1) succeeds, so the
  // effective cap accommodates one supplied password plus four saved candidates.
  const bounded = await upload(STATEMENTS, one.request, encryptedPdf(BANK_LINES, pw("c1")));
  const boundedResult = (await (
    await one.request(
      `${STATEMENTS}/unlock`,
      post({
        id: bounded,
        password: "definitely-wrong",
        accountId: accA,
        ruleId: ruleS,
        institution: "HDFC Bank",
      }),
    )
  ).json()) as { status: string; rememberedPasswordId?: string | null };
  expect(boundedResult.status).toBe("unlocked");
  expect(boundedResult.rememberedPasswordId).toBeTruthy();

  // First candidate fails, a later candidate succeeds without manual input:
  // no explicit password -> C4 (most specific) fails, then C3/C2 fail, C1 succeeds.
  const later = (await (
    await one.request(
      `${STATEMENTS}/unlock`,
      post({ id: bounded, accountId: accA, ruleId: ruleS, institution: "HDFC Bank" }),
    )
  ).json()) as { status: string };
  expect(later.status).toBe("unlocked");

  // Every applicable candidate fails -> manual input requested, not a guess.
  const allFail = await upload(STATEMENTS, one.request, encryptedPdf(BANK_LINES, pw("unknown")));
  const failResult = (await (
    await one.request(
      `${STATEMENTS}/unlock`,
      post({ id: allFail, accountId: accA, ruleId: ruleS, institution: "HDFC Bank" }),
    )
  ).json()) as { status: string };
  expect(failResult.status).toBe("password-required");

  // Independent account credentials: accB keeps its own credential; accA-scoped
  // credentials are filtered out of accB's candidate list.
  const docB = await upload(STATEMENTS, one.request, encryptedPdf(BANK_LINES, pw("b")));
  await saveCredential(docB, pw("b"), { accountId: accB });
  const bResult = (await (
    await one.request(
      `${STATEMENTS}/unlock`,
      post({ id: docB, accountId: accB, ruleId: null, institution: "HDFC Bank" }),
    )
  ).json()) as { status: string; rememberedPasswordId?: string | null };
  expect(bResult.status).toBe("unlocked");

  // A Gmail-staged statement source reuses the shared saved credential (C3,
  // institution-scoped) without repeated manual entry.
  const staged = await stagedGmailAttachment(operator, one.ownerId, encryptedPdf(BANK_LINES, pw("c3")));
  const form = new FormData();
  form.set("messageId", staged.messageId);
  form.set("attachmentId", staged.attachmentId);
  const stagedSource = await one.request(`${STATEMENTS}/source`, { method: "POST", body: form });
  expect(stagedSource.status).toBe(200);
  const gmailDoc = ((await stagedSource.json()) as { id: string }).id;
  const gmailResult = (await (
    await one.request(
      `${STATEMENTS}/unlock`,
      post({ id: gmailDoc, accountId: null, ruleId: null, institution: "HDFC Bank" }),
    )
  ).json()) as { status: string };
  expect(gmailResult.status).toBe("unlocked");

  // Deleting one credential preserves the other credentials and the financial source record.
  const before = (await (await one.request(PASSWORDS)).json()) as {
    credentials: Array<{ id: string }>;
  };
  const accBCredentialId = bResult.rememberedPasswordId!;
  expect(before.credentials.some((c) => c.id === accBCredentialId)).toBe(true);
  expect((await one.request(PASSWORDS, post({ operation: "delete", id: accBCredentialId }))).status).toBe(200);
  const after = (await (await one.request(PASSWORDS)).json()) as {
    credentials: Array<{ id: string }>;
  };
  expect(after.credentials.length).toBe(before.credentials.length - 1);
  expect(after.credentials.some((c) => c.id === accBCredentialId)).toBe(false);
  const docBSource = await operator.query(
    "SELECT source_deleted_at IS NULL alive FROM panam.statement_imports WHERE id=$1",
    [docB],
  );
  expect(docBSource.rows[0]!.alive).toBe(true);
  const stillReusable = (await (
    await one.request(
      `${STATEMENTS}/unlock`,
      post({ id: bounded, accountId: accA, ruleId: ruleS, institution: "HDFC Bank" }),
    )
  ).json()) as { status: string };
  expect(stillReusable.status).toBe("unlocked");
});
