#!/usr/bin/env node
/**
 * B5.3b.2 TEST-ONLY operator script. NOT a product feature. NOT a public endpoint.
 *
 * Seeds reusable, uniquely-identifiable SYNTHETIC staged-email fixtures on the
 * isolated Panam test DB ONLY (no existing authenticated API can create
 * `panam.email_import_*` without fetching live Gmail).
 *
 * HARD SAFETY (refuses otherwise; no secrets printed; sanitized errors):
 *  - Target lock: project snowy-water-81475825 + database panam_b1_dev ONLY.
 *    Rejects production/unknown/pooled/non-isolated; verifies current_database +
 *    operator `panam_b1_dev_owner` + direct Neon host BEFORE any mutation.
 *  - Requires explicit synthetic owner (--owner <uuid>); verifies panam.owners.
 *  - Requires explicit opt-in env PANAM_B53B2_ALLOW_ISOLATED=1.
 *  - Optional PANAM_B53B2_TARGET_PROJECT must equal snowy-water-81475825.
 *  - Does NOT modify runtime credentials / vault keys / Google tokens / production.
 *  - Does NOT create/fabricate Google identities, OAuth tokens, or sessions.
 *  - Does NOT bypass authentication or weaken financial-import authorization.
 *    Seeding `panam.email_import_*` does NOT make `/api/financial-imports/*`
 *    `financialImport` routes available to a guest: `linkedSubject` still requires
 *    a REAL Google-linked, non-guest synthetic owner (docs/b53b2-fixtures.md).
 *  - Seeds ONLY synthetic `panam.email_import_*`. NO approved ledger records
 *    (no `panam.transactions`/`panam.accounts` raw SQL; use financial APIs).
 *    NO schema migration. NO object-storage deletion. NO provider calls.
 *  - PANAM_GMAIL_VERIFICATION=locked untouched; no live Gmail fetching.
 *  - Unique `b53b2-<tag>-` ids; idempotent; preserves all unrelated records.
 *  - --dry-run prints plan, mutates nothing. --cleanup removes ONLY own fixtures.
 *
 * Usage:
 *   node --env-file=backend/.env.b22-isolated scripts/seed-b53b2-synthetic.mjs --owner <uuid> [--tag t] [--dry-run]
 *   ... --owner <uuid> [--tag t]                 (seed)
 *   ... --owner <uuid> [--tag t] --cleanup
 * Requires DATABASE_URL_UNPOOLED (direct, panam_b1_dev_owner, panam_b1_dev).
 */
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { readFileSync, existsSync } from "node:fs";

const require = createRequire(import.meta.url);
const pg = require("pg");

const PROJECT_ID = "snowy-water-81475825";
const EXPECTED_DATABASE = "panam_b1_dev";
const EXPECTED_OPERATOR = "panam_b1_dev_owner";
const FIXTURE_PDF = "e2e/fixtures/panam-b31-q7k4m2.pdf";
const FIXTURE_EMAIL_DOMAIN = "example.invalid"; // reserved, non-real

const die = (m) => { console.error("[seed-b53b2] refused:", m); process.exit(2); };
const arg = (n, d) => { const i = process.argv.indexOf(n); return i >= 0 ? process.argv[i + 1] : d; };
const has = (n) => process.argv.includes(n);
const sanitize = (s) =>
  String(s)
    .replace(/postgres(ql)?:\/\/[^\s"'`<>)\]]+/gi, "postgresql://[REDACTED]")
    .replace(/(password|secret|token|key)\s*[:=]\s*[^\s"'`,&;]+/gi, "$1=[REDACTED]")
    .slice(0, 200);
const sha256 = (b) => createHash("sha256").update(b).digest("hex");

const owner = arg("--owner");
const mapAccount = arg("--account");   // verified actual bank/card account id (no mutation); sets email_import task/rule target_id
const mapCard = arg("--card");
const mapCategory = arg("--category"); // verified actual category id (no mutation); recorded mapping
const tag = (arg("--tag", "default") || "default").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 40) || "default";
const dryRun = has("--dry-run");
const cleanup = has("--cleanup");
const fixture = `b53b2-${tag}`;
const sender = `${fixture}@${FIXTURE_EMAIL_DOMAIN}`;
const statementSender = `${fixture}-statements@${FIXTURE_EMAIL_DOMAIN}`;
const syntheticGoogleSubject = `${fixture}-synthetic-subject`; // NOT a real Google subject/token

if (process.env.PANAM_B53B2_ALLOW_ISOLATED !== "1") die("set PANAM_B53B2_ALLOW_ISOLATED=1.");
if (!owner) die("explicit synthetic owner required: --owner <uuid>.");
if (!/^[0-9a-fA-F-]{36}$/.test(owner)) die("--owner must be a uuid.");
if (process.env.PANAM_B1_DATABASE && process.env.PANAM_B1_DATABASE !== EXPECTED_DATABASE)
  die(`PANAM_B1_DATABASE must be ${EXPECTED_DATABASE}.`);
if (process.env.PANAM_B53B2_TARGET_PROJECT && process.env.PANAM_B53B2_TARGET_PROJECT !== PROJECT_ID)
  die(`PANAM_B53B2_TARGET_PROJECT must be ${PROJECT_ID}.`);

const url = process.env.DATABASE_URL_UNPOOLED;
if (!url) die("operator URL not provided.");
let ep; try { ep = new URL(url); } catch { die("operator URL could not be parsed."); }
if (ep.protocol !== "postgres:" && ep.protocol !== "postgresql:") die("scheme not allowed.");
if (ep.hostname.includes("-pooler")) die("pooled URL not allowed; use direct.");
if (!ep.hostname.endsWith(".neon.tech")) die("unknown host; isolated Neon target required.");
if (/prod|production/i.test(ep.hostname)) die("production target rejected.");
if (decodeURIComponent(ep.pathname.slice(1)) !== EXPECTED_DATABASE) die(`database must be ${EXPECTED_DATABASE}.`);
if (decodeURIComponent(ep.username) !== EXPECTED_OPERATOR) die(`operator must be ${EXPECTED_OPERATOR}.`);

function m(suffix, subject, body, at, kind) {
  return { gmail: `${fixture}-gmail-${suffix}`, sender: kind === "statement" ? statementSender : sender, subject: `${fixture} ${subject}`, body, at, kind: kind || "transaction" };
}
const messages = [
  m("bank-debit", "bank debit", `Dear customer, Rs. 250.00 debited from A/c ending 4321 on 06-12-2026 to UPI/${fixture}-STORE. Available balance Rs. 750.00.`, "2026-12-06T06:00:00Z"),
  m("bank-credit", "bank credit", `Rs. 100.00 credited to A/c ending 4321 on 06-12-2026 by UPI/${fixture}-REFUND. Available balance Rs. 850.00.`, "2026-12-06T07:00:00Z"),
  m("card-purchase", "card purchase", `Alert: INR 250.00 spent on Credit Card ending 9988 at ${fixture}-STORE on 06-Dec-2026.`, "2026-12-06T08:00:00Z"),
  m("card-refund", "card refund", `INR 100.00 refund credited to Credit Card ending 9988 from ${fixture}-STORE on 06-Dec-2026.`, "2026-12-06T09:00:00Z"),
  m("duplicate", "duplicate", `Dear customer, Rs. 112.00 debited from A/c ending 4321 on 06-12-2026 to UPI/${fixture}-STORE. Available balance Rs. 1100.00.`, "2026-12-06T06:00:00Z"),
  m("ambiguous", "ambiguous", `Transaction of Rs. 250.00 on 06-12-2026. Reference ${fixture}.`, "2026-12-06T10:00:00Z"),
  m("overlap", "overlapping", `Rs. 250.00 debited from A/c ending 4321 on 06-12-2026 UPI/${fixture}-STORE; also on your statement.`, "2026-12-06T11:00:00Z"),
  m("card-payment", "card payment", `Credit Card ending 9988 payment received Rs. 100.00 on 06-12-2026.`, "2026-12-06T12:00:00Z"),
  m("transfer", "transfer", `Rs. 100.00 transferred from A/c ending 4321 to A/c ending 9988 on 06-12-2026.`, "2026-12-06T13:00:00Z"),
  m("emi", "emi", `EMI installment Rs. 100.00 debited for Credit Card ending 9988 on 06-12-2026.`, "2026-12-06T14:00:00Z"),
  m("stmt-bank", "bank statement", `Your account statement is attached.`, "2026-12-06T15:00:00Z", "statement"),
  m("stmt-card", "card statement", `Your credit card statement is attached.`, "2026-12-06T16:00:00Z", "statement"),
];

const pdfBytes = existsSync(FIXTURE_PDF) ? readFileSync(FIXTURE_PDF) : null;

const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 15000 });
await client.connect();

try {
  const ident = await client.query("SELECT current_database() AS db, current_user AS u");
  if (ident.rows[0].db !== EXPECTED_DATABASE) die(`current_database is not ${EXPECTED_DATABASE}.`);
  if (ident.rows[0].u !== EXPECTED_OPERATOR) die(`current_user is not ${EXPECTED_OPERATOR}.`);
  const owned = await client.query("SELECT 1 FROM panam.owners WHERE id=$1", [owner]);
  if (!owned.rowCount) die("synthetic owner not found in panam.owners.");
  // verified actual mappings (read-only; no ledger/account/category mutation; no rename/replace)
  const mapAccountRow = mapAccount ? (await client.query("SELECT id,type FROM panam.accounts WHERE owner_id=$1 AND id=$2 AND deleted_at_ms IS NULL", [owner, mapAccount])).rows[0] : null;
  if (mapAccount && !mapAccountRow) die("--account not found for owner.");
  const mapCardRow = mapCard ? (await client.query("SELECT id,type FROM panam.accounts WHERE owner_id=$1 AND id=$2 AND deleted_at_ms IS NULL", [owner, mapCard])).rows[0] : null;
  if (mapCard && !mapCardRow) die("--card not found for owner.");
  const mapCategoryRow = mapCategory ? (await client.query("SELECT id FROM panam.categories WHERE owner_id=$1 AND id=$2 AND deleted_at_ms IS NULL", [owner, mapCategory])).rows[0] : null;
  if (mapCategory && !mapCategoryRow) die("--category not found for owner.");
  const targetAccount = mapAccount ?? null;

  const before = (await client.query(
    "SELECT (SELECT count(*)::int FROM panam.transactions WHERE owner_id=$1) t,(SELECT count(*)::int FROM panam.accounts WHERE owner_id=$1) a,(SELECT count(*)::int FROM panam.email_import_messages WHERE owner_id=$1 AND gmail_id NOT LIKE $2) m",
    [owner, `${fixture}-gmail-%`],
  )).rows[0];

  if (cleanup) {
    if (dryRun) {
      console.log(JSON.stringify({ mode: "cleanup-dry-run", fixture, would_remove: "only own b53b2 fixtures", preserve_unrelated: true }, null, 1));
    } else {
      await client.query("BEGIN");
      try {
        await client.query("DELETE FROM panam.email_import_matches WHERE owner_id=$1 AND run_id IN (SELECT id FROM panam.email_import_runs WHERE owner_id=$1 AND google_subject=$2)", [owner, syntheticGoogleSubject]);
        await client.query("DELETE FROM panam.email_import_tasks WHERE owner_id=$1 AND run_id IN (SELECT id FROM panam.email_import_runs WHERE owner_id=$1 AND google_subject=$2)", [owner, syntheticGoogleSubject]);
        await client.query("DELETE FROM panam.email_import_attachments WHERE owner_id=$1 AND filename LIKE $2", [owner, `${fixture}%`]);
        await client.query("DELETE FROM panam.email_import_attachments WHERE owner_id=$1 AND message_id IN (SELECT id FROM panam.email_import_messages WHERE owner_id=$1 AND gmail_id LIKE $2)", [owner, `${fixture}-gmail-%`]);
        await client.query("DELETE FROM panam.email_import_messages WHERE owner_id=$1 AND gmail_id LIKE $2", [owner, `${fixture}-gmail-%`]);
        await client.query("DELETE FROM panam.email_import_runs WHERE owner_id=$1 AND google_subject=$2", [owner, syntheticGoogleSubject]);
        await client.query("DELETE FROM panam.email_import_rules WHERE owner_id=$1 AND sender LIKE $2 AND subject_contains=$3", [owner, `${fixture}%`, fixture]);
        await client.query("COMMIT");
        console.log(JSON.stringify({ mode: "cleanup", fixture, removed: "own b53b2 fixtures", preserve_unrelated: true }, null, 1));
      } catch (e) { await client.query("ROLLBACK").catch(() => {}); throw e; }
    }
  } else if (dryRun) {
    console.log(JSON.stringify({
      mode: "dry-run", fixture, project: PROJECT_ID, database: EXPECTED_DATABASE, operator: EXPECTED_OPERATOR,
      owner_verified: true, preserve_unrelated: true, preserve_before: before, mutates_nothing: true, verified_mapping: { account: mapAccountRow ?? null, card: mapCardRow ?? null, category: mapCategoryRow ?? null, no_ledger_mutation: true },
      would_insert: { email_import_rules: 2, email_import_runs: 2, email_import_tasks: 2, email_import_messages: messages.length, email_import_attachments: pdfBytes ? 2 : 0, email_import_matches: messages.length },
      note: "no ledger seeding; no Google; no schema change; Gmail locked",
    }, null, 1));
  } else {
    await client.query("BEGIN");
    try {
      // idempotent: remove any prior runs of THIS fixture (own subject only), child-first
      await client.query("DELETE FROM panam.email_import_matches WHERE owner_id=$1 AND run_id IN (SELECT id FROM panam.email_import_runs WHERE owner_id=$1 AND google_subject=$2)", [owner, syntheticGoogleSubject]);
      await client.query("DELETE FROM panam.email_import_tasks WHERE owner_id=$1 AND run_id IN (SELECT id FROM panam.email_import_runs WHERE owner_id=$1 AND google_subject=$2)", [owner, syntheticGoogleSubject]);
      await client.query("DELETE FROM panam.email_import_runs WHERE owner_id=$1 AND google_subject=$2", [owner, syntheticGoogleSubject]);
      const ruleTxnId = (await client.query("SELECT id FROM panam.email_import_rules WHERE owner_id=$1 AND sender=$2 AND kind='transaction'", [owner, sender])).rows[0]?.id
        ?? (await client.query("INSERT INTO panam.email_import_rules(owner_id,sender,subject_contains,kind,target_id,enabled) VALUES($1,$2,$3,'transaction',$4,true) RETURNING id", [owner, sender, fixture, targetAccount])).rows[0].id;
      const ruleStmtId = (await client.query("SELECT id FROM panam.email_import_rules WHERE owner_id=$1 AND sender=$2 AND kind='statement'", [owner, statementSender])).rows[0]?.id
        ?? (await client.query("INSERT INTO panam.email_import_rules(owner_id,sender,subject_contains,kind,enabled) VALUES($1,$2,$3,'statement',true) RETURNING id", [owner, statementSender, fixture])).rows[0].id;
      const rv = (await client.query("SELECT gen_random_uuid() id")).rows[0].id;

      const runTxn = (await client.query("INSERT INTO panam.email_import_runs(owner_id,google_subject,finished_at,status) VALUES($1,$2,clock_timestamp(),'complete') RETURNING id", [owner, syntheticGoogleSubject])).rows[0].id;
      const runStmt = (await client.query("INSERT INTO panam.email_import_runs(owner_id,google_subject,finished_at,status) VALUES($1,$2,clock_timestamp(),'complete') RETURNING id", [owner, syntheticGoogleSubject])).rows[0].id;

      await client.query("INSERT INTO panam.email_import_tasks(owner_id,run_id,rule_id,rule_version,sender,subject_contains,kind,target_id,range_start,range_end,done) VALUES($1,$2,$3,$4,$5,$6,'transaction',$7,'2026-12-01T00:00:00Z','2026-12-31T00:00:00Z',true)", [owner, runTxn, ruleTxnId, rv, sender, fixture, targetAccount]);
      await client.query("INSERT INTO panam.email_import_tasks(owner_id,run_id,rule_id,rule_version,sender,subject_contains,kind,range_start,range_end,done) VALUES($1,$2,$3,$4,$5,$6,'statement','2026-12-01T00:00:00Z','2026-12-31T00:00:00Z',true)", [owner, runStmt, ruleStmtId, rv, statementSender, fixture]);

      const msgIds = {};
      for (const x of messages) {
        const id = (await client.query(
          "INSERT INTO panam.email_import_messages(owner_id,gmail_id,sender,subject,received_at,body,body_format,content_omitted,omitted_attachments,status) VALUES($1,$2,$3,$4,$5,$6,'plain',false,0,'staged') ON CONFLICT (owner_id,gmail_id) DO UPDATE SET body=EXCLUDED.body RETURNING id",
          [owner, x.gmail, x.sender, x.subject, x.at, x.body],
        )).rows[0].id;
        msgIds[x.gmail] = id;
      }

      // synthetic PDF attachments (reuse repo synthetic unencrypted fixture; shared reference across two statement messages; NO fabricated encrypted PDF/credentials)
      let attachments = 0, sha = null;
      if (pdfBytes) {
        sha = sha256(pdfBytes);
        const att1 = (await client.query("INSERT INTO panam.email_import_attachments(owner_id,message_id,gmail_part_id,filename,sha256,bytes) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT (owner_id,message_id,gmail_part_id) DO UPDATE SET bytes=EXCLUDED.bytes RETURNING id", [owner, msgIds[`${fixture}-gmail-stmt-bank`], `${fixture}-part-bank`, `${fixture}-bank.pdf`, sha, pdfBytes])).rows[0].id;
        const att2 = (await client.query("INSERT INTO panam.email_import_attachments(owner_id,message_id,gmail_part_id,filename,sha256,bytes) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT (owner_id,message_id,gmail_part_id) DO UPDATE SET bytes=EXCLUDED.bytes RETURNING id", [owner, msgIds[`${fixture}-gmail-stmt-card`], `${fixture}-part-card`, `${fixture}-card.pdf`, sha, pdfBytes])).rows[0].id;
        attachments = 2; void att1; void att2;
        // shared attachment references are satisfied by same bytes/sha + retention shared checks; no duplicate physical row fabricated.
      }

      for (const x of messages) {
        const stmt = x.kind === "statement";
        await client.query("INSERT INTO panam.email_import_matches(owner_id,run_id,rule_id,message_id,newly_staged) VALUES($1,$2,$3,$4,true) ON CONFLICT (owner_id,run_id,rule_id,message_id) DO NOTHING",
          [owner, stmt ? runStmt : runTxn, stmt ? ruleStmtId : ruleTxnId, msgIds[x.gmail]]);
      }
      await client.query("COMMIT");

      const verify = (await client.query(
        `SELECT
           (SELECT count(*)::int FROM panam.email_import_messages WHERE owner_id=$1 AND gmail_id LIKE $2) messages,
           (SELECT count(*)::int FROM panam.email_import_matches x JOIN panam.email_import_tasks t ON t.owner_id=x.owner_id AND t.run_id=x.run_id AND t.rule_id=x.rule_id WHERE x.owner_id=$1 AND t.subject_contains=$3) matches_with_task,
           (SELECT count(*)::int FROM panam.email_import_attachments WHERE owner_id=$1 AND filename LIKE $4) attachments,
           (SELECT count(*)::int FROM panam.email_import_attachments a JOIN panam.email_import_messages m ON m.owner_id=a.owner_id AND m.id=a.message_id WHERE a.owner_id=$1 AND a.filename LIKE $4) attachments_linked,
           (SELECT count(*)::int FROM panam.email_import_messages WHERE owner_id<>$1 AND gmail_id LIKE $2) cross_owner_leak,
           (SELECT count(*)::int FROM panam.transactions WHERE owner_id=$1) txn_after,
           (SELECT count(*)::int FROM panam.accounts WHERE owner_id=$1) acct_after`,
        [owner, `${fixture}-gmail-%`, fixture, `${fixture}%`],
      )).rows[0];
      const preservedLedger = verify.txn_after === before.t && verify.acct_after === before.a;
      console.log(JSON.stringify({
        mode: "seed", fixture, project: PROJECT_ID, database: EXPECTED_DATABASE, operator: EXPECTED_OPERATOR, owner,
        verified_mapping: { account: mapAccountRow ?? null, card: mapCardRow ?? null, category: mapCategoryRow ?? null, no_ledger_mutation: true },
        verify, preserve_unrelated: true, preserved_ledger_counts: preservedLedger, before_ledger: { transactions: before.t, accounts: before.a },
        source_hash_algorithm: "sha256", source_sha256_prefix: sha ? sha.slice(0, 12) + "…" : null, synthetic_pdf_reused: pdfBytes ? FIXTURE_PDF : null,
        attachments, note: "no ledger seeded; no Google fabricated; Gmail locked; no schema change",
      }, null, 1));
    } catch (e) { await client.query("ROLLBACK").catch(() => {}); throw e; }
  }
} catch (e) {
  console.error("[seed-b53b2] error:", sanitize(e?.message || "unknown"));
  process.exit(1);
} finally { await client.end().catch(() => {}); }
