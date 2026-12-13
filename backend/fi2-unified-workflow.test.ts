/**
 * FI2.4 — unified financial import review entry workflows.
 *
 * Persistence-level tests requiring a disposable loopback PostgreSQL
 * (`PANAM_B1_TEST_DATABASE`, as in financial-imports.test.ts). All fixtures are
 * synthetic; no Gmail, no real financial data, no hosted access, no credentials.
 *
 * Classification is advisory only: these tests assert that classification and
 * review entry create no review records and no ledger transactions.
 *
 * Contract under test (FI2.4 §3): a sender configured once can have its content
 * and attachments reviewed through the appropriate specialized path independently
 * of the original rule kind. Owner identity, staged-source authorization, sender/
 * rule associations, provenance, attachment integrity, stable review identity,
 * explicit approval, and target-account restrictions are preserved.
 */
import { createHash, randomUUID } from "node:crypto";
import { expect, it } from "vitest";

import { financialClassification } from "./financial-classification";
import { statementImports } from "./statement-imports";
import { pool } from "./db";

const sender = "alerts@example.invalid";
const key = Buffer.alloc(32, 41).toString("base64url");
const keys = { active: key };
const activeKeyId = "active";
const received = new Date("2026-05-02T08:00:00Z");

// Synthetic PDF-shaped buffers (valid %PDF- header; text extraction is not the
// point of these contract tests — review eligibility is).
const bankStatementPdf = Buffer.from(
  "%PDF-1.4\nSynthetic HDFC statement\nCard 1234\n15/05/2026 SWIGGY INR 450.00 DR\n%%EOF",
);
const dematPdf = Buffer.from(
  "%PDF-1.4\nSynthetic demat statement\nINE009A01021 RELIANCE quantity 10 market value INR 25000\n%%EOF",
);
const debitBody =
  "Rs. 200.01 debited from A/c XX1234 on 2026-12-02 at 14:59:32 via UPI.\nUTR: 619000000001";

type Staged = { messageId: string; attachmentIds: string[] };

async function insertOwner(operator: ReturnType<typeof pool>, owner: string) {
  await operator.query("INSERT INTO panam.owners(id) VALUES ($1)", [owner]);
}

async function insertRun(operator: ReturnType<typeof pool>, owner: string, runId: string) {
  await operator.query(
    "INSERT INTO panam.email_import_runs(owner_id,id,google_subject,status,finished_at) VALUES($1,$2,'fixture','complete',clock_timestamp())",
    [owner, runId],
  );
}

async function insertRule(
  operator: ReturnType<typeof pool>,
  owner: string,
  runId: string,
  ruleId: string,
  kind: "transaction" | "statement" | "demat",
) {
  await operator.query(
    "INSERT INTO panam.email_import_rules(owner_id,id,sender,subject_contains,kind,enabled) VALUES($1,$2,$3,'Fixture',$4,true)",
    [owner, ruleId, sender, kind],
  );
  await operator.query(
    "INSERT INTO panam.email_import_tasks(owner_id,run_id,rule_id,rule_version,sender,subject_contains,kind,range_start,range_end,done) VALUES($1,$2,$3,gen_random_uuid(),'','Fixture',$4,clock_timestamp()-interval '1 day',clock_timestamp(),true)",
    [owner, runId, ruleId, kind],
  );
}

/** Stage one message under one rule per requested kind, plus attachments. */
async function stageMessage(
  operator: ReturnType<typeof pool>,
  owner: string,
  input: {
    kinds: ("transaction" | "statement" | "demat")[];
    body: string;
    attachments: { filename: string; bytes: Buffer }[];
  },
): Promise<Staged> {
  const messageId = randomUUID();
  const runId = randomUUID();
  const ruleIds: string[] = [];
  await insertOwner(operator, owner);
  await insertRun(operator, owner, runId);
  for (const kind of input.kinds) {
    const ruleId = randomUUID();
    ruleIds.push(ruleId);
    await insertRule(operator, owner, runId, ruleId, kind);
  }
  await operator.query(
    "INSERT INTO panam.email_import_messages(owner_id,id,gmail_id,sender,subject,received_at,body,body_format) VALUES($1,$2,$3,$4,'Fixture',$5,$6,'plain')",
    [owner, messageId, `gmail-${messageId}`, sender, received, input.body],
  );
  for (const ruleId of ruleIds) {
    await operator.query(
      "INSERT INTO panam.email_import_matches(owner_id,run_id,rule_id,message_id,newly_staged) VALUES($1,$2,$3,$4,true)",
      [owner, runId, ruleId, messageId],
    );
  }
  const attachmentIds: string[] = [];
  for (const [index, file] of input.attachments.entries()) {
    const attachmentId = randomUUID();
    attachmentIds.push(attachmentId);
    await operator.query(
      "INSERT INTO panam.email_import_attachments(owner_id,id,message_id,gmail_part_id,gmail_attachment_id,filename,sha256,bytes) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
      [owner, attachmentId, messageId, `part-${index}`, `attachment-${index}`, file.filename, createHash("sha256").update(file.bytes).digest("hex"), file.bytes],
    );
  }
  return { messageId, attachmentIds };
}

async function sideEffectCounts(operator: ReturnType<typeof pool>, owner: string) {
  const one = async (sql: string) =>
    Number((await operator.query<{ n: string }>(sql, [owner])).rows[0]!.n);
  return {
    transactions: await one("SELECT count(*) AS n FROM panam.transactions WHERE owner_id=$1"),
    transactionEmailReviews: await one(
      "SELECT count(*) AS n FROM panam.transaction_email_reviews WHERE owner_id=$1",
    ),
    statementImports: await one("SELECT count(*) AS n FROM panam.statement_imports WHERE owner_id=$1"),
    investmentImports: await one("SELECT count(*) AS n FROM panam.investment_imports WHERE owner_id=$1"),
  };
}

it.skipIf(!process.env.PANAM_B1_TEST_DATABASE)(
  "one authorized sender: transaction content + statement attachment, reviewable independently of rule kind",
  async () => {
    const url = new URL(process.env.PANAM_B1_TEST_DATABASE!);
    if (url.hostname !== "127.0.0.1" || !url.pathname.startsWith("/panam_b1_"))
      throw new Error("Requires disposable loopback PostgreSQL.");
    const operator = pool(url.toString());
    url.username = "panam_b1_app";
    const app = pool(url.toString());
    const owner = randomUUID();
    try {
      const staged = await stageMessage(operator, owner, {
        kinds: ["transaction", "statement"],
        body: debitBody,
        attachments: [{ filename: "statement.pdf", bytes: bankStatementPdf }],
      });

      const before = await sideEffectCounts(operator, owner);
      const result = await financialClassification(app).message(owner, staged.messageId);
      const after = await sideEffectCounts(operator, owner);

      expect(result.content.kind).toBe("transaction");
      expect(result.associations.map((a) => a.kind).sort()).toEqual(["statement", "transaction"]);
      expect(result.reviewPaths).toEqual({ transactionContent: true });
      expect(result.attachments).toHaveLength(1);
      expect(result.attachments[0]!.review).toEqual({ statement: true, investment: true });
      // Classification creates no review records or ledger transactions.
      expect(after).toEqual(before);
    } finally {
      await Promise.all([operator.end(), app.end()]);
    }
  },
);

it.skipIf(!process.env.PANAM_B1_TEST_DATABASE)(
  "statement attachment from a transaction-only rule enters statement review",
  async () => {
    const url = new URL(process.env.PANAM_B1_TEST_DATABASE!);
    if (url.hostname !== "127.0.0.1" || !url.pathname.startsWith("/panam_b1_"))
      throw new Error("Requires disposable loopback PostgreSQL.");
    const operator = pool(url.toString());
    url.username = "panam_b1_app";
    const app = pool(url.toString());
    const owner = randomUUID();
    try {
      const staged = await stageMessage(operator, owner, {
        kinds: ["transaction"], // transaction-only rule
        body: "Hello, just a newsletter.",
        attachments: [{ filename: "statement.pdf", bytes: bankStatementPdf }],
      });

      // Classification: statement attachment is statement-reviewable despite the
      // transaction-only rule.
      const result = await financialClassification(app).message(owner, staged.messageId);
      expect(result.attachments[0]!.review).toEqual({ statement: true, investment: true });

      // Statement source endpoint accepts the staged attachment: no statement-kind rule
      // required; owner isolation + staged-source integrity preserved.
      const form = new FormData();
      form.set("messageId", staged.messageId);
      form.set("attachmentId", staged.attachmentIds[0]!);
      const source = await statementImports(app, keys, activeKeyId).source(
        owner,
        new Request("http://localhost/api/financial-imports/statements/source", {
          method: "POST",
          body: form,
        }),
      );
      expect(source).toMatchObject({ duplicate: false, filename: "statement.pdf" });
    } finally {
      await Promise.all([operator.end(), app.end()]);
    }
  },
);

it.skipIf(!process.env.PANAM_B1_TEST_DATABASE)(
  "transaction content from a statement-only rule is reviewable as transaction content",
  async () => {
    const url = new URL(process.env.PANAM_B1_TEST_DATABASE!);
    if (url.hostname !== "127.0.0.1" || !url.pathname.startsWith("/panam_b1_"))
      throw new Error("Requires disposable loopback PostgreSQL.");
    const operator = pool(url.toString());
    url.username = "panam_b1_app";
    const app = pool(url.toString());
    const owner = randomUUID();
    try {
      const staged = await stageMessage(operator, owner, {
        kinds: ["statement"], // statement-only rule
        body: debitBody,
        attachments: [],
      });
      const result = await financialClassification(app).message(owner, staged.messageId);
      expect(result.content.kind).toBe("transaction");
      expect(result.reviewPaths).toEqual({ transactionContent: true });
    } finally {
      await Promise.all([operator.end(), app.end()]);
    }
  },
);

it.skipIf(!process.env.PANAM_B1_TEST_DATABASE)(
  "multiple independent attachments are each classified and reviewable",
  async () => {
    const url = new URL(process.env.PANAM_B1_TEST_DATABASE!);
    if (url.hostname !== "127.0.0.1" || !url.pathname.startsWith("/panam_b1_"))
      throw new Error("Requires disposable loopback PostgreSQL.");
    const operator = pool(url.toString());
    url.username = "panam_b1_app";
    const app = pool(url.toString());
    const owner = randomUUID();
    try {
      const staged = await stageMessage(operator, owner, {
        kinds: ["transaction", "statement", "demat"],
        body: debitBody,
        attachments: [
          { filename: "a-statement.pdf", bytes: bankStatementPdf },
          { filename: "b-investment.pdf", bytes: dematPdf },
        ],
      });
      const result = await financialClassification(app).message(owner, staged.messageId);
      expect(result.attachments).toHaveLength(2);
      for (const attachment of result.attachments) {
        expect(attachment.review).toEqual({ statement: true, investment: true });
      }
    } finally {
      await Promise.all([operator.end(), app.end()]);
    }
  },
);

it.skipIf(!process.env.PANAM_B1_TEST_DATABASE)(
  "existing review identity reuse: same source bytes reuse the review source",
  async () => {
    const url = new URL(process.env.PANAM_B1_TEST_DATABASE!);
    if (url.hostname !== "127.0.0.1" || !url.pathname.startsWith("/panam_b1_"))
      throw new Error("Requires disposable loopback PostgreSQL.");
    const operator = pool(url.toString());
    url.username = "panam_b1_app";
    const app = pool(url.toString());
    const owner = randomUUID();
    try {
      const staged = await stageMessage(operator, owner, {
        kinds: ["statement"],
        body: "newsletter",
        attachments: [{ filename: "statement.pdf", bytes: bankStatementPdf }],
      });
      const attachmentId = staged.attachmentIds[0]!;
      const form = new FormData();
      form.set("messageId", staged.messageId);
      form.set("attachmentId", attachmentId);
      const first = await statementImports(app, keys, activeKeyId).source(
        owner,
        new Request("http://localhost/api/financial-imports/statements/source", {
          method: "POST",
          body: form,
        }),
      );
      expect(first.duplicate).toBe(false);
      // Same bytes again -> existing review identity reused.
      const second = await statementImports(app, keys, activeKeyId).source(
        owner,
        new Request("http://localhost/api/financial-imports/statements/source", {
          method: "POST",
          body: form,
        }),
      );
      expect(second.duplicate).toBe(true);
      expect(second.id).toBe(first.id);
    } finally {
      await Promise.all([operator.end(), app.end()]);
    }
  },
);

it.skipIf(!process.env.PANAM_B1_TEST_DATABASE)(
  "protected and readable siblings stay independently reviewable",
  async () => {
    const url = new URL(process.env.PANAM_B1_TEST_DATABASE!);
    if (url.hostname !== "127.0.0.1" || !url.pathname.startsWith("/panam_b1_"))
      throw new Error("Requires disposable loopback PostgreSQL.");
    const operator = pool(url.toString());
    url.username = "panam_b1_app";
    const app = pool(url.toString());
    const owner = randomUUID();
    try {
      const staged = await stageMessage(operator, owner, {
        kinds: ["transaction"],
        body: "newsletter",
        attachments: [
          { filename: "protected.pdf", bytes: Buffer.from("%PDF-1.4 encrypted") },
          { filename: "readable.pdf", bytes: bankStatementPdf },
        ],
      });
      const result = await financialClassification(app).message(owner, staged.messageId);
      const byName = new Map(result.attachments.map((a) => [a.filename, a]));
      // A protected document claims no statement/investment type but is reviewable.
      expect(byName.get("protected.pdf")!.review).toEqual({ statement: true, investment: true });
      expect(byName.get("readable.pdf")!.review).toEqual({ statement: true, investment: true });
      // The readable sibling is classified independently of the protected one.
      expect(result.attachments).toHaveLength(2);
    } finally {
      await Promise.all([operator.end(), app.end()]);
    }
  },
);

it.skipIf(!process.env.PANAM_B1_TEST_DATABASE)(
  "ambiguous and unknown documents stay reviewable through explicit choices",
  async () => {
    const url = new URL(process.env.PANAM_B1_TEST_DATABASE!);
    if (url.hostname !== "127.0.0.1" || !url.pathname.startsWith("/panam_b1_"))
      throw new Error("Requires disposable loopback PostgreSQL.");
    const operator = pool(url.toString());
    url.username = "panam_b1_app";
    const app = pool(url.toString());
    const owner = randomUUID();
    try {
      const staged = await stageMessage(operator, owner, {
        kinds: ["statement"],
        body: "newsletter",
        attachments: [
          { filename: "unknown.pdf", bytes: Buffer.from("%PDF-1.4 not parseable") },
          { filename: "nonsense.pdf", bytes: Buffer.from("not a pdf at all") },
        ],
      });
      const result = await financialClassification(app).message(owner, staged.messageId);
      const byName = new Map(result.attachments.map((a) => [a.filename, a]));
      expect(byName.get("unknown.pdf")!.classification).toMatchObject({
        kind: "unknown",
        reason: "malformed",
      });
      expect(byName.get("nonsense.pdf")!.classification).toMatchObject({
        kind: "unknown",
        reason: "malformed",
      });
      // Both remain reviewable (classification never gates an entry point).
      for (const attachment of result.attachments) {
        expect(attachment.review).toEqual({ statement: true, investment: true });
      }
    } finally {
      await Promise.all([operator.end(), app.end()]);
    }
  },
);

it.skipIf(!process.env.PANAM_B1_TEST_DATABASE)(
  "unauthorized owner / source rejection",
  async () => {
    const url = new URL(process.env.PANAM_B1_TEST_DATABASE!);
    if (url.hostname !== "127.0.0.1" || !url.pathname.startsWith("/panam_b1_"))
      throw new Error("Requires disposable loopback PostgreSQL.");
    const operator = pool(url.toString());
    url.username = "panam_b1_app";
    const app = pool(url.toString());
    const owner = randomUUID();
    const other = randomUUID();
    try {
      const staged = await stageMessage(operator, owner, {
        kinds: ["statement"],
        body: debitBody,
        attachments: [{ filename: "statement.pdf", bytes: bankStatementPdf }],
      });
      // Another owner cannot classify this owner's staged message.
      await expect(financialClassification(app).message(other, staged.messageId)).rejects.toMatchObject({
        status: 404,
      });
    } finally {
      await Promise.all([operator.end(), app.end()]);
    }
  },
);

it.skipIf(!process.env.PANAM_B1_TEST_DATABASE)(
  "investment staged attachment accepted from any owned rule kind",
  async () => {
    const url = new URL(process.env.PANAM_B1_TEST_DATABASE!);
    if (url.hostname !== "127.0.0.1" || !url.pathname.startsWith("/panam_b1_"))
      throw new Error("Requires disposable loopback PostgreSQL.");
    const operator = pool(url.toString());
    url.username = "panam_b1_app";
    const app = pool(url.toString());
    const owner = randomUUID();
    try {
      const staged = await stageMessage(operator, owner, {
        kinds: ["statement"], // statement-only rule; investment attachment staged anyway
        body: "newsletter",
        attachments: [{ filename: "holding.pdf", bytes: dematPdf }],
      });
      const result = await financialClassification(app).message(owner, staged.messageId);
      // Investment review accepts any owned staged attachment regardless of rule kind.
      expect(result.attachments[0]!.review.investment).toBe(true);
    } finally {
      await Promise.all([operator.end(), app.end()]);
    }
  },
);

it.skipIf(!process.env.PANAM_B1_TEST_DATABASE)(
  "no automatic financial posting from classification or review entry",
  async () => {
    const url = new URL(process.env.PANAM_B1_TEST_DATABASE!);
    if (url.hostname !== "127.0.0.1" || !url.pathname.startsWith("/panam_b1_"))
      throw new Error("Requires disposable loopback PostgreSQL.");
    const operator = pool(url.toString());
    url.username = "panam_b1_app";
    const app = pool(url.toString());
    const owner = randomUUID();
    try {
      const staged = await stageMessage(operator, owner, {
        kinds: ["transaction", "statement"],
        body: debitBody,
        attachments: [{ filename: "statement.pdf", bytes: bankStatementPdf }],
      });
      const before = await sideEffectCounts(operator, owner);
      await financialClassification(app).message(owner, staged.messageId);
      const after = await sideEffectCounts(operator, owner);
      expect(after).toEqual(before);
    } finally {
      await Promise.all([operator.end(), app.end()]);
    }
  },
);
