/**
 * FI2.3.2 — independent classification of staged Gmail message content and
 * attachments. Pure domain tests always run; persistence-level tests require a
 * disposable loopback PostgreSQL (PANAM_B1_TEST_DATABASE, as in
 * financial-imports.test.ts). All fixtures are synthetic; no Gmail, no real
 * financial data, no hosted access. Classification is read-only: these tests
 * also assert that no review records, ledger transactions or balances are
 * created.
 */
import { createHash, randomUUID } from "node:crypto";
import { expect, it } from "vitest";

import {
  classifyDocumentText,
  emailContentKind,
} from "../src/domain/import/gmailClassification";
import { financialClassification } from "./financial-classification";
import { pool } from "./db";

// ---------------------------------------------------------------- fixtures --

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
/** Synthetic one-page text PDF (same construction as investment-imports fixtures). */
function fixturePdf(lines: string[], password?: string) {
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
  return Buffer.from(pdf);
}

const bankStatementLines = [
  "HDFC Bank Credit Card Statement",
  "Statement Period: 01-05-2026 to 31-05-2026",
  "Card Number Ending 1234",
  "Opening Balance: INR 1,000.00",
  "Total Amount Due: INR 2,500.00",
  "15/05/2026 SWIGGY INR 450.00 DR",
];
const dematStatementLines = [
  "CDSL",
  "Consolidated Account Statement",
  "Account No XX1234",
  "Statement Period: 2026-10-01 to 2026-10-31",
  "Valuation Date: 2026-10-31",
  "INE009A01021 RELIANCE INDUSTRIES EQUITY quantity 10.000 market value INR 25000.00",
];
const debitEmailBody =
  "Rs. 1,23,456.07 has been debited from your A/c XX1234 to VPA kirana@upi on 04-12-26 at 4:35 PM IST.\nUPI Ref No 618472930011\nAvl Bal: INR 1,024.03\nNarration: Kirana supplies";

// ------------------------------------------------------- pure domain checks --

it("classifies bank or card statement text from existing statement parser evidence", () => {
  const result = classifyDocumentText(bankStatementLines.join("\n"));
  expect(result).toMatchObject({
    kind: "statement",
    format: "hdfc",
    institution: expect.stringMatching(/HDFC Bank/i),
    accountLastFour: "1234",
    periodStart: "2026-05-01",
    periodEnd: "2026-05-31",
    transactionLines: 1,
  });
});

it("classifies demat or investment statement text from existing investment extractor evidence", () => {
  const result = classifyDocumentText(dematStatementLines.join("\n"));
  if (result.kind !== "investment") throw new Error(`expected investment, got ${result.kind}`);
  expect(result.candidateKinds.length).toBeGreaterThan(0);
  // Ambiguity stays visible: statement-style facts were also present.
  expect(result.alsoStatementLike).toBe(true);
});

it("keeps readable documents without statement or investment evidence unknown", () => {
  expect(classifyDocumentText("Hello, this is a personal letter with no financial tables.")).toEqual({
    kind: "unknown",
    reason: "unrecognized",
  });
});

it("maps message content evidence deterministically", () => {
  const debit = { direction: "debit", amountMinor: 12345607, restriction: null };
  expect(emailContentKind({ contentOmitted: false, hasBody: true, evidence: debit })).toBe(
    "transaction",
  );
  // Restriction-only evidence (specialized or unsuccessful mail) is still transaction content.
  expect(
    emailContentKind({
      contentOmitted: false,
      hasBody: true,
      evidence: { direction: null, amountMinor: null, restriction: "specialized" },
    }),
  ).toBe("transaction");
  // Schema-valid but evidence-less content is ordinary mail, not a transaction.
  expect(
    emailContentKind({
      contentOmitted: false,
      hasBody: true,
      evidence: { direction: null, amountMinor: null, restriction: null },
    }),
  ).toBe("none");
  expect(emailContentKind({ contentOmitted: false, hasBody: true, evidence: null })).toBe("none");
  expect(emailContentKind({ contentOmitted: true, hasBody: false, evidence: null })).toBe(
    "unavailable",
  );
  expect(emailContentKind({ contentOmitted: false, hasBody: false, evidence: debit })).toBe(
    "unavailable",
  );
});

// ------------------------------------------------ persistence-level checks --

type Staged = { messageId: string; attachmentIds: string[] };

it.skipIf(!process.env.PANAM_B1_TEST_DATABASE)(
  "classifies content and attachments independently without creating any review or ledger records",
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
      await operator.query("INSERT INTO panam.owners(id) VALUES ($1),($2)", [owner, other]);
      const staged = await stageMessage(operator, owner, {
        body: debitEmailBody,
        bodyFormat: "plain" as const,
        attachments: [
          { filename: "a-statement.pdf", bytes: fixturePdf(bankStatementLines) },
          { filename: "b-investment.pdf", bytes: fixturePdf(dematStatementLines) },
        ],
        ruleKinds: ["transaction", "statement"],
      });

      const before = await sideEffectCounts(operator, owner);
      const result = await financialClassification(app).message(owner, staged.messageId);
      const after = await sideEffectCounts(operator, owner);

      // Transaction content classified independently of the attachments.
      expect(result.content.kind).toBe("transaction");
      expect(result.content.evidence).toMatchObject({
        parser: "general",
        direction: "debit",
        amountMinor: 12345607,
        localDate: "2026-12-04",
      });
      // Both rule associations retained; multiple rules do not duplicate the
      // review candidate identity (one classification for one message).
      expect(result.associations.map((a) => a.kind).sort()).toEqual(["statement", "transaction"]);
      expect(result.reviewPaths).toEqual({ transactionContent: true });

      // Attachments classified independently of each other and of the content.
      expect(result.attachments).toHaveLength(2);
      expect(result.attachments[0]).toMatchObject({
        filename: "a-statement.pdf",
        classification: { kind: "statement", format: "hdfc", accountLastFour: "1234" },
      });
      expect(result.attachments[1]?.classification.kind).toBe("investment");
      // Existing review entry points are reported, not created.
      expect(result.attachments[0]?.review).toEqual({ statement: true, investment: true });
      expect(result.attachments[1]?.review).toEqual({ statement: true, investment: true });

      // No side effects: no review records, no ledger transactions, no staging writes.
      expect(after).toEqual(before);
      expect(after.transactions).toBe(0);
      expect(after.transactionEmailReviews).toBe(0);
      expect(after.statementImports).toBe(0);
      expect(after.investmentImports).toBe(0);

      // Owner isolation: another owner (or another session for the same owner)
      // cannot classify someone else's staged message.
      await expect(
        financialClassification(app).message(other, staged.messageId),
      ).rejects.toMatchObject({ status: 404 });
    } finally {
      await Promise.all([operator.end(), app.end()]);
    }
  },
);

it.skipIf(!process.env.PANAM_B1_TEST_DATABASE)(
  "keeps protected attachments unclassified and independently reviewable next to siblings",
  async () => {
    const url = new URL(process.env.PANAM_B1_TEST_DATABASE!);
    if (url.hostname !== "127.0.0.1" || !url.pathname.startsWith("/panam_b1_"))
      throw new Error("Requires disposable loopback PostgreSQL.");
    const operator = pool(url.toString());
    url.username = "panam_b1_app";
    const app = pool(url.toString());
    const owner = randomUUID();
    try {
      await operator.query("INSERT INTO panam.owners(id) VALUES ($1)", [owner]);
      const staged = await stageMessage(operator, owner, {
        body: "Hello, this is a newsletter without transaction details.",
        bodyFormat: "plain" as const,
        attachments: [
          { filename: "protected.pdf", bytes: fixturePdf(["Encrypted document"], "fixture") },
          { filename: "readable.pdf", bytes: fixturePdf(bankStatementLines) },
          { filename: "unknown.pdf", bytes: Buffer.from("%PDF-1.4 not a parseable document") },
        ],
        ruleKinds: ["transaction"],
      });

      const result = await financialClassification(app).message(owner, staged.messageId);

      // Non-transaction content stays none (no fabricated evidence).
      expect(result.content.kind).toBe("none");
      expect(result.content.evidence).toBeUndefined();
      expect(result.reviewPaths).toEqual({ transactionContent: true });

      const byName = new Map(result.attachments.map((a) => [a.filename, a]));
      // Protected: no statement/investment type claimed; unlock flows through
      // the existing FI2.5 vault + proofs after staging into a review source.
      expect(byName.get("protected.pdf")?.classification).toEqual({ kind: "protected" });
      // Sibling readable attachment is classified and reviewable independently.
      expect(byName.get("readable.pdf")?.classification).toMatchObject({
        kind: "statement",
        format: "hdfc",
      });
      // Malformed document stays unknown but listed and reviewable.
      expect(byName.get("unknown.pdf")?.classification).toEqual({
        kind: "unknown",
        reason: "malformed",
      });
      expect(
        [...byName.values()].every((a) => a.review.investment),
      ).toBe(true);

      // Content omitted (purged staged copy) is reported unavailable, not none.
      await operator.query(
        "UPDATE panam.email_import_messages SET body=NULL,body_format=NULL,content_omitted=true WHERE id=$1",
        [staged.messageId],
      );
      const omitted = await financialClassification(app).message(owner, staged.messageId);
      expect(omitted.content.kind).toBe("unavailable");
      // Attachment classification evidence does not depend on the message body.
      expect(omitted.attachments.find((a) => a.filename === "readable.pdf")?.classification)
        .toMatchObject({ kind: "statement" });
    } finally {
      await Promise.all([operator.end(), app.end()]);
    }
  },
);

// ------------------------------------------------------------------ helpers --

async function stageMessage(
  operator: ReturnType<typeof pool>,
  owner: string,
  input: {
    body: string;
    bodyFormat: "plain" | "html";
    attachments: { filename: string; bytes: Buffer }[];
    ruleKinds: ("transaction" | "statement" | "demat")[];
  },
): Promise<Staged> {
  const { createHash } = await import("node:crypto");
  const messageId = randomUUID();
  const runId = randomUUID();
  const received = new Date("2026-05-02T08:00:00Z");
  await operator.query(
    "INSERT INTO panam.email_import_runs(owner_id,id,google_subject,status,finished_at) VALUES($1,$2,'fixture','complete',clock_timestamp())",
    [owner, runId],
  );
  // Matches reference the staged message, so the message is inserted first.
  await operator.query(
    "INSERT INTO panam.email_import_messages(owner_id,id,gmail_id,sender,subject,received_at,body,body_format) VALUES($1,$2,$3,'alerts@example.invalid','Fixture',$4,$5,$6)",
    [owner, messageId, `gmail-${messageId}`, received, input.body, input.bodyFormat],
  );
  const ruleIds: string[] = [];
  for (const kind of input.ruleKinds) {
    const ruleId = randomUUID();
    ruleIds.push(ruleId);
    await operator.query(
      "INSERT INTO panam.email_import_rules(owner_id,id,sender,subject_contains,kind,enabled) VALUES($1,$2,'alerts@example.invalid','Fixture',$3,true)",
      [owner, ruleId, kind],
    );
    await operator.query(
      "INSERT INTO panam.email_import_tasks(owner_id,run_id,rule_id,rule_version,sender,subject_contains,kind,range_start,range_end,done) VALUES($1,$2,$3,gen_random_uuid(),'alerts@example.invalid','Fixture',$4,clock_timestamp()-interval '1 day',clock_timestamp(),true)",
      [owner, runId, ruleId, kind],
    );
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
      [
        owner,
        attachmentId,
        messageId,
        `part-${index}`,
        `attachment-${index}`,
        file.filename,
        createHash("sha256").update(file.bytes).digest("hex"),
        file.bytes,
      ],
    );
  }
  return { messageId, attachmentIds };
}

async function sideEffectCounts(operator: ReturnType<typeof pool>, owner: string) {
  const one = async (sql: string) =>
    Number((await operator.query<{ n: string }>(sql, [owner])).rows[0]!.n);
  // Owner-scoped: the shared serial suite legitimately creates rows for other
  // owners; classification must create none for this owner.
  return {
    transactions: await one("SELECT count(*) AS n FROM panam.transactions WHERE owner_id=$1"),
    transactionEmailReviews: await one(
      "SELECT count(*) AS n FROM panam.transaction_email_reviews WHERE owner_id=$1",
    ),
    statementImports: await one(
      "SELECT count(*) AS n FROM panam.statement_imports WHERE owner_id=$1",
    ),
    statementReviewLines: await one(
      "SELECT count(*) AS n FROM panam.statement_review_lines WHERE owner_id=$1",
    ),
    investmentImports: await one(
      "SELECT count(*) AS n FROM panam.investment_imports WHERE owner_id=$1",
    ),
    investmentReviewLines: await one(
      "SELECT count(*) AS n FROM panam.investment_review_lines WHERE owner_id=$1",
    ),
    messages: await one("SELECT count(*) AS n FROM panam.email_import_messages WHERE owner_id=$1"),
    attachments: await one(
      "SELECT count(*) AS n FROM panam.email_import_attachments WHERE owner_id=$1",
    ),
    matches: await one("SELECT count(*) AS n FROM panam.email_import_matches WHERE owner_id=$1"),
  };
}
