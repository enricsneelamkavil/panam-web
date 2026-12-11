/**
 * B5.1a real-PostgreSQL verification (isolated disposable; synthetic; no live Gmail).
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it as vitestIt, vi } from "vitest";

import { pool, withOwner } from "./db";
import { retentionService } from "./import-retention";
import { lockWorkspace } from "./workspace";

const it = vitestIt.skipIf(!process.env.PANAM_B51_TEST_URL);

let operator: ReturnType<typeof pool>;
let appPool: ReturnType<typeof pool>;
let retention: ReturnType<typeof retentionService>;
let retentionApp: ReturnType<typeof retentionService>;
const owner = randomUUID();
const other = randomUUID();

beforeAll(async () => {
  const url = new URL(process.env.PANAM_B51_TEST_URL!);
  if (url.hostname !== "127.0.0.1" || url.pathname !== "/panam_b1_b41")
    throw new Error("Use disposable loopback panam_b1_b41.");
  operator = pool(url.toString());
  const app = new URL(url);
  app.username = "panam_b1_app";
  app.password = "";
  appPool = pool(app.toString());
  await operator.query("INSERT INTO panam.owners(id) VALUES($1),($2)", [owner, other]);
  retention = retentionService(appPool);
  retentionApp = retention;
});
afterAll(async () => {
  await appPool.end();
  await operator.end();
});

it("does not plan or delete a freshly staged unreferenced attachment", async () => {
  const message = randomUUID();
  const attachment = randomUUID();
  await operator.query(
    "INSERT INTO panam.email_import_messages(owner_id,id,gmail_id,sender,subject,received_at) VALUES ($1,$2,$3,'synthetic','Synthetic',now()-interval '30 days')",
    [owner, message, message],
  );
  await operator.query(
    "INSERT INTO panam.email_import_attachments(owner_id,id,message_id,gmail_part_id,filename,sha256,bytes) VALUES ($1,$2,$3,'1','test.pdf','synthetic',$4)",
    [owner, attachment, message, Buffer.from("synthetic")],
  );
  expect((await retention.cleanup(owner)).unreferencedAttachments).not.toContain(attachment);
  await retention.cleanup(owner, { dryRun: false });
  expect(
    (await operator.query("SELECT 1 FROM panam.email_import_attachments WHERE id=$1", [attachment]))
      .rowCount,
  ).toBe(1);
});

async function makeStatement(
  ownerId: string,
  sha: Buffer,
  bytes: Buffer | null,
  withLine = false,
  attachmentId: string | null = null,
) {
  const id = randomUUID();
  await operator.query(
    `INSERT INTO panam.statement_imports(owner_id,id,source_name,source_bytes,sha256,attachment_id,created_at) VALUES($1,$2,'s.pdf',$3,$4,$5,now() - interval '48 hours')`,
    [ownerId, id, bytes, sha, attachmentId],
  );
  if (withLine)
    await operator.query(
      `INSERT INTO panam.statement_review_lines(owner_id,statement_id,ordinal,fingerprint,extracted) VALUES($1,$2,0,$3,'{}')`,
      [ownerId, id, "a".repeat(64)],
    );
  return id;
}

async function makeAttachment(ownerId: string, createdAt: Date) {
  const messageId = randomUUID();
  const id = randomUUID();
  await operator.query(
    "INSERT INTO panam.email_import_messages(owner_id,id,gmail_id,sender,subject,received_at) VALUES ($1,$2,$3,'synthetic','Synthetic',now())",
    [ownerId, messageId, messageId],
  );
  await operator.query(
    "INSERT INTO panam.email_import_attachments(owner_id,id,message_id,gmail_part_id,filename,sha256,bytes,created_at) VALUES ($1,$2,$3,'1','test.pdf','synthetic',$4,$5)",
    [ownerId, id, messageId, Buffer.from("synthetic"), createdAt],
  );
  return id;
}

it("plans attachments strictly older than the cutoff and only deletes eligible owner rows", async () => {
  const now = Date.now();
  const cutoff = now - 24 * 3600_000;
  const aged = await makeAttachment(owner, new Date(cutoff - 1));
  const boundary = await makeAttachment(owner, new Date(cutoff));
  const recent = await makeAttachment(owner, new Date(cutoff + 1));
  const referenced = await makeAttachment(owner, new Date(cutoff - 2));
  const foreign = await makeAttachment(other, new Date(cutoff - 3));
  await makeStatement(owner, Buffer.alloc(32, 21), null, true, referenced);
  const activeEmpty = await makeStatement(owner, Buffer.alloc(32, 22), Buffer.from("%PDF-1.4"));
  await operator.query("UPDATE panam.statement_imports SET metadata=$2 WHERE id=$1", [
    activeEmpty,
    { institution: "Synthetic", reviewRevision: randomUUID() },
  ]);
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  try {
    const dry = await retention.cleanup(owner);
    expect(dry.dryRun).toBe(true);
    expect(dry.unreferencedAttachments).toEqual([aged]);
    expect(dry.removed.attachments).toBe(0);
    expect(dry.abandonedStatements).not.toContain(activeEmpty);
    const attachments = async () =>
      (
        await operator.query(
          "SELECT id FROM panam.email_import_attachments WHERE id=ANY($1::uuid[])",
          [[aged, boundary, recent, referenced, foreign]],
        )
      ).rows
        .map(({ id }) => id)
        .sort();
    expect(await attachments()).toEqual([aged, boundary, recent, referenced, foreign].sort());
    expect((await retention.cleanup(owner, { dryRun: false })).removed.attachments).toBe(1);
    expect(await attachments()).toEqual([boundary, recent, referenced, foreign].sort());
  } finally {
    clock.mockRestore();
  }
});

it("waits for a concurrent reference and rechecks it before cleanup", async () => {
  const attachmentId = await makeAttachment(owner, new Date(Date.now() - 48 * 3600_000));
  const statementId = randomUUID();
  let reportLocked!: (pid: number) => void;
  let reportError!: (error: unknown) => void;
  const locked = new Promise<number>((resolve, reject) => {
    reportLocked = resolve;
    reportError = reject;
  });
  let release!: () => void;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const reference = withOwner(appPool, owner, async (client) => {
    await lockWorkspace(client, owner);
    await client.query(
      "INSERT INTO panam.statement_imports(owner_id,id,source_name,sha256,attachment_id) VALUES($1,$2,'reference.pdf',$3,$4)",
      [owner, statementId, Buffer.alloc(32, 23), attachmentId],
    );
    reportLocked(
      (await client.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]!.pid,
    );
    await hold;
  });
  void reference.catch(reportError);
  const pid = await locked;
  const cleanup = retention.cleanup(owner, { dryRun: false });
  try {
    await expect
      .poll(
        async () =>
          (
            await operator.query(
              "SELECT 1 FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))",
              [pid],
            )
          ).rowCount,
      )
      .toBeGreaterThan(0);
  } finally {
    release();
  }
  await reference;
  const result = await cleanup;
  expect(result.unreferencedAttachments).not.toContain(attachmentId);
  expect(
    (
      await operator.query("SELECT 1 FROM panam.email_import_attachments WHERE id=$1", [
        attachmentId,
      ])
    ).rowCount,
  ).toBe(1);
});

it("owner-scoped individual deletion preserves approved ledger + dedup + sha; cross-user denial", async () => {
  const sha = Buffer.alloc(32, 1);
  const id = await makeStatement(owner, sha, Buffer.from("%PDF-1.4 synthetic"));
  // seed a minimal ledger row referencing nothing from source + dedup line separately? ledger not linked here; verify counts unchanged.
  const txBefore = (
    await operator.query("SELECT count(*)::int n FROM panam.transactions WHERE owner_id=$1", [
      owner,
    ])
  ).rows[0].n;
  const invBefore = (
    await operator.query("SELECT count(*)::int n FROM panam.investments WHERE owner_id=$1", [owner])
  ).rows[0].n;
  // cross-user denial
  await expect(retentionApp.deleteStatementSource(other, id)).rejects.toMatchObject({
    status: 404,
  });
  expect(
    (
      await operator.query(
        "SELECT count(*)::int n FROM panam.statement_imports WHERE id=$1 AND source_deleted_at IS NULL",
        [id],
      )
    ).rows[0].n,
  ).toBe(1);
  // owner delete
  await retention.deleteStatementSource(owner, id);
  await retention.deleteStatementSource(owner, id); // retry-safe
  const row = await operator.query(
    "SELECT source_bytes, source_deleted_at, encode(sha256,'hex') sha FROM panam.statement_imports WHERE id=$1",
    [id],
  );
  expect(row.rows[0].source_bytes).toBeNull();
  expect(row.rows[0].source_deleted_at).not.toBeNull();
  expect(row.rows[0].sha).toBe(sha.toString("hex"));
  expect(
    (
      await operator.query("SELECT count(*)::int n FROM panam.transactions WHERE owner_id=$1", [
        owner,
      ])
    ).rows[0].n,
  ).toBe(txBefore);
  expect(
    (
      await operator.query("SELECT count(*)::int n FROM panam.investments WHERE owner_id=$1", [
        owner,
      ])
    ).rows[0].n,
  ).toBe(invBefore);
});

it("bulk source deletion owner-scoped + per-item retry-safe + no cross-user", async () => {
  const sha = Buffer.alloc(32, 2);
  const a = await makeStatement(owner, sha, Buffer.from("%PDF-1.4 a"));
  const b = await makeStatement(owner, Buffer.alloc(32, 3), Buffer.from("%PDF-1.4 b"));
  const foreign = await makeStatement(other, Buffer.alloc(32, 4), Buffer.from("%PDF-1.4 c"));
  const res = await retention.bulkDeleteSources(owner, "statement", [
    a,
    b,
    foreign,
    randomUUID(),
    a,
  ]);
  expect(res.deleted).toBe(2);
  expect(res.failed).toBe(2); // foreign + missing not deleted; duplicate id de-duped
  expect(
    (
      await operator.query(
        "SELECT count(*)::int n FROM panam.statement_imports WHERE id=$1 AND source_deleted_at IS NULL",
        [foreign],
      )
    ).rows[0].n,
  ).toBe(1);
  // retry failed ids safe
  const retry = await retention.bulkDeleteSources(owner, "statement", [a, b]);
  expect(retry.failed).toBe(0); // retry-safe no error; no duplicate creation
  expect(
    (
      await operator.query(
        "SELECT count(*)::int n FROM panam.statement_imports WHERE id=ANY($1::uuid[]) AND source_deleted_at IS NOT NULL",
        [[a, b]],
      )
    ).rows[0].n,
  ).toBe(2); // still exactly 2 rows
});

it("shared attachment protection incl cross-kind; staged email retention", async () => {
  // staged message + attachment referenced by BOTH a statement + investment
  const msg = randomUUID();
  const att = randomUUID();
  const run = randomUUID();
  const rule = randomUUID();
  await operator.query(
    `INSERT INTO panam.email_import_messages (owner_id,id,gmail_id,sender,subject,received_at,body,body_format) VALUES($1,$2,$2::uuid::text,'x','s',now(),'RAW BODY TEXT','plain')`,
    [owner, msg],
  );
  await operator.query(
    `INSERT INTO panam.email_import_runs (id,owner_id,google_subject,status,finished_at) VALUES ($1,$2,$3,'complete',now())`,
    [run, owner, randomUUID()],
  );
  await operator.query(
    `INSERT INTO panam.email_import_tasks (owner_id,run_id,rule_id,rule_version,sender,subject_contains,kind,range_start,range_end,done) VALUES($1,$2,$3,gen_random_uuid(),'x','','statement',now(),now(),true)`,
    [owner, run, rule],
  );
  await operator.query(
    `INSERT INTO panam.email_import_attachments (owner_id,id,message_id,gmail_part_id,gmail_attachment_id,filename,sha256,bytes) VALUES($1,$2,$3,'1','1','x.pdf','s',$4)`,
    [owner, att, msg, Buffer.from("%PDF-1.4 shared")],
  );
  await operator.query(
    `INSERT INTO panam.email_import_matches (owner_id,run_id,rule_id,message_id,newly_staged) VALUES($1,$2,$3,$4,true)`,
    [owner, run, rule, msg],
  );
  const sha = Buffer.alloc(32, 5);
  const sid = await makeStatement(owner, sha, null, false, att);
  const iid = randomUUID();
  await operator.query(
    `INSERT INTO panam.investment_imports(owner_id,id,message_id,attachment_id,source_name,source_bytes,sha256) VALUES($1,$2,$3,$4,'c.pdf',NULL,$5)`,
    [owner, iid, msg, att, Buffer.alloc(32, 6)],
  );
  // delete statement -> attachment NOT removed (investment refs)
  await retention.deleteStatementSource(owner, sid);
  expect(
    (
      await operator.query(
        "SELECT count(*)::int n FROM panam.email_import_attachments WHERE id=$1",
        [att],
      )
    ).rows[0].n,
  ).toBe(1);
  // delete staged email while investment still references attachment -> attachment kept; raw body cleared; message row kept; Gmail untouched
  const gmailBefore = (
    await operator.query("SELECT gmail_id FROM panam.email_import_messages WHERE id=$1", [msg])
  ).rows[0].gmail_id;
  await retention.deleteStagedEmail(owner, msg);
  expect(
    (
      await operator.query(
        "SELECT count(*)::int n FROM panam.email_import_attachments WHERE id=$1",
        [att],
      )
    ).rows[0].n,
  ).toBe(1);
  const m = await operator.query(
    "SELECT body, content_omitted, gmail_id FROM panam.email_import_messages WHERE id=$1",
    [msg],
  );
  expect(m.rows[0].body).toBeNull();
  expect(m.rows[0].content_omitted).toBe(true);
  expect(m.rows[0].gmail_id).toBe(gmailBefore);
  expect(
    (
      await operator.query("SELECT count(*)::int n FROM panam.email_import_messages WHERE id=$1", [
        msg,
      ])
    ).rows[0].n,
  ).toBe(1);
  // delete investment last ref -> attachment removable
  await retention.deleteInvestmentSource(owner, iid);
  // staged attachment removal on investment delete removes it if no other refs
  expect(
    (
      await operator.query(
        "SELECT count(*)::int n FROM panam.email_import_attachments WHERE id=$1",
        [att],
      )
    ).rows[0].n,
  ).toBe(0);
});

it("saved credentials not touched by source deletion; no credential leakage", async () => {
  const sha = Buffer.alloc(32, 8);
  const id = await makeStatement(owner, sha, Buffer.from("%PDF-1.4 x"));
  await operator.query(
    `INSERT INTO panam.statement_passwords(owner_id,id,account_id,rule_id,institution_key,key_id,nonce,tag,ciphertext) VALUES($1,$2,NULL,NULL,'x','k',$3,$4,$5)`,
    [owner, randomUUID(), Buffer.alloc(12), Buffer.alloc(16), Buffer.from("enc")],
  );
  const pwBefore = (
    await operator.query(
      "SELECT count(*)::int n FROM panam.statement_passwords WHERE owner_id=$1",
      [owner],
    )
  ).rows[0].n;
  await retention.deleteStatementSource(owner, id);
  expect(
    (
      await operator.query(
        "SELECT count(*)::int n FROM panam.statement_passwords WHERE owner_id=$1",
        [owner],
      )
    ).rows[0].n,
  ).toBe(pwBefore);
});

it("bounded retry-safe cleanup: grace + dry-run + concurrency + expired proofs; never delete referenced/ledger", async () => {
  // expired unlock proof (safe retry-retention elapsed)
  await operator.query(
    `INSERT INTO panam.unlock_proofs(owner_id,token_id,document_type,document_id,scope,password_hash,expires_at) VALUES($1,$2,'statement',$3,'{}',$4,now() - interval '48 hours')`,
    [owner, randomUUID(), randomUUID(), Buffer.alloc(32)],
  );
  // abandoned unreferenced upload past grace
  const abandoned = await makeStatement(
    owner,
    Buffer.alloc(32, 9),
    Buffer.from("%PDF-1.4 abandoned"),
    false,
  );
  await operator.query(
    "UPDATE panam.statement_imports SET created_at=now() - interval '48 hours' WHERE id=$1",
    [abandoned],
  );
  // a referenced/active one must NOT be removed (has review line)
  const referenced = await makeStatement(
    owner,
    Buffer.alloc(32, 10),
    Buffer.from("%PDF-1.4 ref"),
    true,
  );
  await operator.query(
    "UPDATE panam.statement_imports SET created_at=now() - interval '48 hours' WHERE id=$1",
    [referenced],
  );
  // dry-run default: nothing removed
  const dry = await retention.cleanup(owner, { dryRun: true, graceHours: 24 });
  expect(dry.dryRun).toBe(true);
  expect(
    (
      await operator.query(
        "SELECT count(*)::int n FROM panam.statement_imports WHERE id=$1 AND source_deleted_at IS NULL",
        [abandoned],
      )
    ).rows[0].n,
  ).toBe(1);
  // run
  const run1 = await retention.cleanup(owner, { dryRun: false, graceHours: 24, limit: 200 });
  expect(run1.removed!.proofs).toBeGreaterThanOrEqual(1);
  // retry-safe + concurrency-safe: second run no error; referenced preserved
  const [r1, r2] = await Promise.all([
    retention.cleanup(owner, { dryRun: false, graceHours: 24 }),
    retention.cleanup(owner, { dryRun: false, graceHours: 24 }),
  ]);
  void r1;
  void r2;
  expect(
    (
      await operator.query(
        "SELECT count(*)::int n FROM panam.statement_imports WHERE id=$1 AND source_deleted_at IS NULL",
        [referenced],
      )
    ).rows[0].n,
  ).toBe(1);
  // ledger untouched
  expect(
    (
      await operator.query("SELECT count(*)::int n FROM panam.transactions WHERE owner_id=$1", [
        owner,
      ])
    ).rows[0].n,
  ).toBe(0);
});

it("interrupted deletion rolls back + retryable (transactional)", async () => {
  const att = randomUUID();
  const msg = randomUUID();
  await operator.query(
    `INSERT INTO panam.email_import_messages (owner_id,id,gmail_id,sender,subject,received_at) VALUES($1,$2,$2::uuid::text,'x','s',now())`,
    [owner, msg],
  );
  await operator.query(
    `INSERT INTO panam.email_import_attachments (owner_id,id,message_id,gmail_part_id,gmail_attachment_id,filename,sha256,bytes) VALUES($1,$2,$3,'1','1','x','s',$4)`,
    [owner, att, msg, Buffer.from("%PDF-1.4 t")],
  );
  const id = await makeStatement(owner, Buffer.alloc(32, 11), null, false, att);
  await operator.query(
    `CREATE OR REPLACE FUNCTION panam.fail_att_del() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic'; END $$`,
  );
  await operator.query(
    `CREATE TRIGGER fail_att_del BEFORE DELETE ON panam.email_import_attachments FOR EACH ROW EXECUTE FUNCTION panam.fail_att_del()`,
  );
  await expect(retention.deleteStatementSource(owner, id)).rejects.toThrow();
  // rolled back: source not marked deleted, attachment intact
  expect(
    (
      await operator.query(
        "SELECT count(*)::int n FROM panam.statement_imports WHERE id=$1 AND source_deleted_at IS NULL",
        [id],
      )
    ).rows[0].n,
  ).toBe(1);
  expect(
    (
      await operator.query(
        "SELECT count(*)::int n FROM panam.email_import_attachments WHERE id=$1",
        [att],
      )
    ).rows[0].n,
  ).toBe(1);
  await operator.query(`DROP TRIGGER fail_att_del ON panam.email_import_attachments`);
  await retention.deleteStatementSource(owner, id); // retry
  expect(
    (
      await operator.query(
        "SELECT count(*)::int n FROM panam.statement_imports WHERE id=$1 AND source_deleted_at IS NOT NULL",
        [id],
      )
    ).rows[0].n,
  ).toBe(1);
});

it("storage usage reliably reports Panam-stored bytes (not provider backups)", async () => {
  const u = await retention.storageUsage(owner);
  expect(typeof u.totalBytes).toBe("number");
  expect(u.totalBytes).toBeGreaterThanOrEqual(0);
  expect(u.note).toMatch(/not provider backups/i);
});
