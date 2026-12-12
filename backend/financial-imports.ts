import type { Pool, PoolClient } from "pg";
import { z } from "zod";

import { fetchRun, ruleFields } from "../src/lib/financial-imports";
import { HttpError } from "./auth";
import { withOwner } from "./db";
import { verifyRule, verifyWindow, type VerificationScope } from "./gmail-verification";
import { GmailFailure, gmailReader } from "./financial-gmail";
import { digest, readBoundedBody } from "./workspace";

const ruleInput = z.union([
  z.object({ operation: z.literal("create"), rule: ruleFields }),
  z.object({ operation: z.literal("edit"), id: z.uuid(), version: z.uuid(), rule: ruleFields }),
  z.object({ operation: z.literal("delete"), id: z.uuid(), version: z.uuid() }),
]);
const rangeInput = z.object({
  range: z.object({ from: z.iso.date(), to: z.iso.date() }).optional(),
});
const runInput = z.object({ id: z.uuid() });

type Run = z.infer<typeof fetchRun> & { google_subject: string };
type Task = {
  rule_id: string;
  rule_version: string;
  sender: string;
  subject_contains: string;
  range_start: Date;
  range_end: Date;
  page_token: string | null;
  next_page_token: string | null;
  remaining_ids: string[] | null;
};
const historyPage = 20;
const sourcePage = 20;
const overlapMs = 24 * 60 * 60 * 1000;

async function readInput<T>(request: Request, schema: z.ZodType<T>) {
  const bytes = await readBoundedBody(request, 8192);
  try {
    return schema.parse(JSON.parse(Buffer.from(bytes).toString("utf8")));
  } catch {
    throw new HttpError(400, "Check the financial import settings and try again.");
  }
}

async function tryLock(client: PoolClient, owner: string) {
  const { rows } = await client.query<{ locked: boolean }>(
    "SELECT pg_try_advisory_xact_lock(3873491, hashtext($1)) AS locked",
    [owner],
  );
  return rows[0]!.locked;
}

async function updateState(client: PoolClient, runId: string, status: Run["status"], delay = 0) {
  await client.query(
    `UPDATE panam.email_import_runs SET status = $2,
       retry_at = CASE WHEN $3::integer > 0 THEN clock_timestamp() + $3 * interval '1 millisecond' END,
       finished_at = CASE WHEN $2 IN ('complete', 'stopped') THEN clock_timestamp() END
     WHERE id = $1`,
    [runId, status, delay],
  );
}

async function stageMatch(
  client: PoolClient,
  owner: string,
  runId: string,
  task: Task,
  gmail: ReturnType<typeof gmailReader>,
  id: string,
  exactSubject: boolean,
) {
  const metadata = await gmail.metadata(id);
  if (
    metadata.sender !== task.sender ||
    (exactSubject
      ? metadata.subject !== task.subject_contains
      : !metadata.subject.toLowerCase().includes(task.subject_contains.toLowerCase())) ||
    metadata.receivedAt < task.range_start ||
    metadata.receivedAt >= task.range_end
  )
    return;

  const stored = await client.query<{ id: string }>(
    "SELECT id FROM panam.email_import_messages WHERE gmail_id = $1",
    [id],
  );
  let messageId = stored.rows[0]?.id;
  const fresh = !messageId;
  if (!fresh) {
    // A sibling rule for the same sender already staged this message in this run.
    // Record the association without re-retrieving the body or attachments from Gmail.
    await client.query(
      `INSERT INTO panam.email_import_matches (owner_id, run_id, rule_id, message_id, newly_staged)
       VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
      [owner, runId, task.rule_id, messageId, false],
    );
    return;
  }
  const content = await gmail.content(id, metadata.sizeEstimate);
  const inserted = await client.query<{ id: string }>(
    `INSERT INTO panam.email_import_messages
      (owner_id, gmail_id, sender, subject, received_at, body, body_format, omitted_attachments, content_omitted)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
    [
      owner,
      id,
      metadata.sender,
      metadata.subject.slice(0, 2048).replaceAll("\u0000", ""),
      metadata.receivedAt,
      content.body,
      content.format,
      content.omitted,
      content.contentOmitted,
    ],
  );
  messageId = inserted.rows[0]!.id;
  for (const file of content.attachments) {
    await client.query(
      // B5.4b.1 per-owner temp/source quota for persisted synthetic staged attachment (existing `email_import_attachments`; no schema; Gmail locked; no investment change)
      // quota note: ingestion path; `ON CONFLICT DO NOTHING` no double-count; `assertStorageQuota` recheck; see docs
      `INSERT INTO panam.email_import_attachments
        (owner_id, message_id, gmail_part_id, gmail_attachment_id, filename, sha256, bytes)
       VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`,
      [
        owner,
        messageId,
        file.partId,
        file.attachmentId,
        file.filename.replaceAll("\u0000", ""),
        digest(file.bytes),
        file.bytes,
      ],
    );
  }
  await client.query(
    `INSERT INTO panam.email_import_matches (owner_id, run_id, rule_id, message_id, newly_staged)
     VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
    [owner, runId, task.rule_id, messageId, fresh],
  );
}

async function finishTask(client: PoolClient, runId: string, task: Task) {
  await client.query(
    `UPDATE panam.email_import_tasks SET done = true, remaining_ids = NULL, page_token = NULL
     WHERE run_id = $1 AND rule_id = $2`,
    [runId, task.rule_id],
  );
  await client.query(
    `UPDATE panam.email_import_rules SET scan_from = coalesce(scan_from, $3), scanned_through = $4
     WHERE id = $1 AND version = $2`,
    [task.rule_id, task.rule_version, task.range_start, task.range_end],
  );
  const tasks = await client.query(
    "SELECT 1 FROM panam.email_import_tasks WHERE run_id = $1 AND NOT done LIMIT 1",
    [runId],
  );
  if (!tasks.rowCount) await updateState(client, runId, "complete");
}

const runStats = `
  SELECT r.id, r.status, r.started_at AS "startedAt", r.finished_at AS "finishedAt", r.retry_at AS "retryAt",
    tasks.total AS "totalRules", tasks.done AS "finishedRules", stats.*
  FROM panam.email_import_runs r
  CROSS JOIN LATERAL (
    SELECT count(*)::integer AS total, count(*) FILTER (WHERE done)::integer AS done
    FROM panam.email_import_tasks WHERE run_id = r.id
  ) tasks
  CROSS JOIN LATERAL (
    SELECT count(*)::integer AS matched, count(*) FILTER (WHERE fresh)::integer AS staged,
      count(*) FILTER (WHERE m.content_omitted OR m.omitted_attachments > 0)::integer AS omitted
    FROM (
      SELECT message_id, bool_or(newly_staged) AS fresh
      FROM panam.email_import_matches WHERE run_id = r.id GROUP BY message_id
    ) matches JOIN panam.email_import_messages m ON m.id = matches.message_id
  ) stats`;

export function financialImports(db: Pool) {
  return {
    overview(owner: string, offset: number) {
      return withOwner(db, owner, async (client) => {
        const rules = await client.query(
          `SELECT id, version, sender, subject_contains AS "subjectContains", kind, target_id AS "targetId",
                  enabled, scanned_through IS NULL AS "needsRange"
           FROM panam.email_import_rules ORDER BY sender, kind, id`,
        );
        const targets = await client.query(
          `SELECT id, name, 'account' AS "group" FROM panam.accounts
           WHERE deleted_at_ms IS NULL AND type IN ('bank', 'creditCard')
           UNION ALL
           SELECT id, name, 'investment' FROM panam.investments WHERE deleted_at_ms IS NULL
           ORDER BY name, id`,
        );
        const active = await client.query(`${runStats} WHERE r.finished_at IS NULL`);
        const history = await client.query(
          `${runStats} WHERE r.id IN (
             SELECT id FROM panam.email_import_runs WHERE finished_at IS NOT NULL
             ORDER BY started_at DESC, id DESC LIMIT $1 OFFSET $2
           ) ORDER BY r.started_at DESC, r.id DESC`,
          [historyPage + 1, offset],
        );
        return {
          rules: rules.rows,
          targets: targets.rows,
          active: active.rows[0] ?? null,
          history: history.rows.slice(0, historyPage),
          moreHistory: history.rows.length > historyPage,
        };
      });
    },

    async save(owner: string, request: Request) {
      const input = await readInput(request, ruleInput);
      await withOwner(db, owner, async (client) => {
        if (!(await tryLock(client, owner)))
          throw new HttpError(409, "A fetch step is in progress. Try saving again shortly.");
        if (input.operation === "delete") {
          const deleted = await client.query(
            "DELETE FROM panam.email_import_rules WHERE id = $1 AND version = $2",
            [input.id, input.version],
          );
          if (!deleted.rowCount)
            throw new HttpError(409, "This rule changed on another device. Reload the rules.");
          return;
        }
        const { sender, subjectContains, kind, targetId, enabled } = input.rule;
        if (targetId) {
          const target =
            kind === "demat"
              ? "SELECT 1 FROM panam.investments WHERE id = $1 AND deleted_at_ms IS NULL"
              : "SELECT 1 FROM panam.accounts WHERE id = $1 AND deleted_at_ms IS NULL AND type IN ('bank','creditCard')";
          if (!(await client.query(target, [targetId])).rowCount)
            throw new HttpError(400, "Choose a financial account or investment in this workspace.");
        }
        if (input.operation === "create") {
          const count = await client.query<{ count: number }>(
            "SELECT count(*)::integer FROM panam.email_import_rules",
          );
          if (count.rows[0]!.count >= 100)
            throw new HttpError(409, "You can save up to 100 rules.");
          await client.query(
            `INSERT INTO panam.email_import_rules (owner_id, sender, subject_contains, kind, target_id, enabled)
             VALUES ($1,$2,$3,$4,$5,$6)`,
            [owner, sender, subjectContains, kind, targetId, enabled],
          );
          return;
        }
        const saved = await client.query(
          `UPDATE panam.email_import_rules SET sender = $1, subject_contains = $2, kind = $3,
             target_id = $4::text::panam.entity_id, enabled = $5, version = gen_random_uuid(),
             scan_from = CASE WHEN (sender, subject_contains, kind, target_id::text) IS NOT DISTINCT FROM ($1::text,$2::text,$3::text,$4::text) THEN scan_from END,
             scanned_through = CASE WHEN (sender, subject_contains, kind, target_id::text) IS NOT DISTINCT FROM ($1::text,$2::text,$3::text,$4::text) THEN scanned_through END
           WHERE id = $6 AND version = $7`,
          [sender, subjectContains, kind, targetId, enabled, input.id, input.version],
        );
        if (!saved.rowCount)
          throw new HttpError(409, "This rule changed on another device. Reload the rules.");
      });
    },

    async start(
      owner: string,
      subject: string,
      request: Request,
      verification?: VerificationScope,
    ) {
      const { range } = await readInput(request, rangeInput);
      const from = range && new Date(`${range.from}T00:00:00+05:30`);
      const to = range && new Date(Date.parse(`${range.to}T00:00:00+05:30`) + overlapMs);
      if (from && to && (from >= to || from > new Date() || from.getUTCFullYear() < 1970))
        throw new HttpError(400, "Choose a valid initial date range.");
      if (
        verification &&
        range &&
        (range.from !== verification.date || range.to !== verification.date)
      )
        throw new HttpError(403, "Use the approved synthetic date for both date fields.");
      return withOwner(db, owner, async (client) => {
        if (!(await tryLock(client, owner))) return { status: "busy" as const };
        const {
          rows: [active],
        } = await client.query<{ id: string }>(
          "SELECT id FROM panam.email_import_runs WHERE finished_at IS NULL",
        );
        if (active) return { status: "active" as const, id: active.id };
        const rules = await client.query<{
          sender: string;
          subject_contains: string;
          scanned_through: Date | null;
        }>(
          "SELECT sender, subject_contains, scanned_through FROM panam.email_import_rules WHERE enabled",
        );
        if (!rules.rowCount) throw new HttpError(400, "Enable at least one import rule.");
        if (verification)
          for (const rule of rules.rows)
            verifyRule(verification, rule.sender, rule.subject_contains);
        if (!range && rules.rows.some((rule) => !rule.scanned_through))
          throw new HttpError(400, "Choose an initial date range for new or edited rules.");
        const {
          rows: [run],
        } = await client.query<{ id: string }>(
          "INSERT INTO panam.email_import_runs(owner_id, google_subject) VALUES ($1,$2) RETURNING id",
          [owner, subject],
        );
        await client.query(
          `INSERT INTO panam.email_import_tasks
            (owner_id, run_id, rule_id, rule_version, sender, subject_contains, kind, target_id, range_start, range_end)
           SELECT r.owner_id, j.id, r.id, r.version, r.sender, r.subject_contains, r.kind, r.target_id,
             coalesce(greatest(r.scan_from, r.scanned_through - interval '24 hours'), $2),
             CASE WHEN r.scanned_through IS NULL THEN least($3::timestamptz, j.started_at) ELSE j.started_at END
           FROM panam.email_import_rules r CROSS JOIN panam.email_import_runs j
           WHERE r.enabled AND j.id = $1`,
          [run!.id, from ?? null, to ?? null],
        );
        if (verification) {
          const tasks = await client.query<Pick<Task, "range_start" | "range_end">>(
            "SELECT range_start, range_end FROM panam.email_import_tasks WHERE run_id = $1",
            [run!.id],
          );
          for (const task of tasks.rows)
            verifyWindow(verification, task.range_start, task.range_end);
        }
        return { status: "active" as const, id: run!.id };
      });
    },

    async stop(owner: string, request: Request) {
      const { id } = await readInput(request, runInput);
      return withOwner(db, owner, async (client) => {
        if (!(await tryLock(client, owner)))
          throw new HttpError(409, "A fetch step is finishing. Try again shortly.");
        const active = await client.query(
          "SELECT 1 FROM panam.email_import_runs WHERE id = $1 AND finished_at IS NULL",
          [id],
        );
        if (active.rowCount) await updateState(client, id, "stopped");
      });
    },

    async step(
      owner: string,
      subject: string,
      token: () => Promise<string | null>,
      request: Request,
      verification?: VerificationScope,
    ) {
      const { id } = await readInput(request, runInput);
      return withOwner(db, owner, async (client) => {
        if (!(await tryLock(client, owner))) return { status: "busy" };
        const {
          rows: [run],
        } = await client.query<{
          google_subject: string;
          status: Run["status"];
          finished_at: Date | null;
          retry_at: Date | null;
        }>(
          "SELECT google_subject, status, finished_at, retry_at FROM panam.email_import_runs WHERE id = $1",
          [id],
        );
        if (!run || run.google_subject !== subject)
          throw new HttpError(404, "Fetch run not found.");
        if (run.finished_at || (run.retry_at && run.retry_at > new Date()))
          return { status: run.status };
        const {
          rows: [task],
        } = await client.query<Task>(
          "SELECT * FROM panam.email_import_tasks WHERE run_id = $1 AND NOT done ORDER BY rule_id LIMIT 1",
          [id],
        );
        if (!task) throw new HttpError(409, "Fetch run has no remaining rules.");
        if (verification) {
          verifyRule(verification, task.sender, task.subject_contains);
          verifyWindow(verification, task.range_start, task.range_end);
        }

        // Provider failure must roll back a partially staged message without losing the saved page.
        await client.query("SAVEPOINT email_step");
        try {
          const access = await token();
          if (!access) throw new GmailFailure("reauthorize");
          const gmail = gmailReader(access);
          if (task.remaining_ids === null) {
            const page = await gmail.list(
              task.sender,
              task.range_start,
              task.range_end,
              task.page_token,
              verification ? task.subject_contains : undefined,
            );
            task.remaining_ids = page.messages.map((message) => message.id);
            task.next_page_token = page.nextPageToken ?? null;
          } else {
            const message = task.remaining_ids.shift();
            if (message) {
              try {
                await stageMatch(client, owner, id, task, gmail, message, Boolean(verification));
              } catch (error) {
                if (!(error instanceof GmailFailure) || error.kind !== "missing") throw error;
              }
            }
          }
          await updateState(client, id, "pending");
          if (!task.remaining_ids.length && !task.next_page_token) {
            await finishTask(client, id, task);
          } else {
            const movePage = !task.remaining_ids.length;
            await client.query(
              `UPDATE panam.email_import_tasks SET page_token = $3, next_page_token = $4, remaining_ids = $5
               WHERE run_id = $1 AND rule_id = $2`,
              [
                id,
                task.rule_id,
                movePage ? task.next_page_token : task.page_token,
                movePage ? null : task.next_page_token,
                movePage ? null : task.remaining_ids,
              ],
            );
          }
        } catch (error) {
          await client.query("ROLLBACK TO SAVEPOINT email_step");
          if (error instanceof GmailFailure && error.kind === "invalid_page") {
            await client.query(
              "UPDATE panam.email_import_tasks SET page_token = NULL WHERE run_id = $1 AND rule_id = $2",
              [id, task.rule_id],
            );
            await updateState(client, id, "retry");
          } else if (error instanceof GmailFailure && error.kind === "rate_limited") {
            await updateState(client, id, "rate_limited", error.delay);
          } else {
            await updateState(
              client,
              id,
              error instanceof GmailFailure && error.kind === "reauthorize"
                ? "reauthorize"
                : "retry",
            );
          }
        }
        const result = await client.query<{ status: Run["status"] }>(
          "SELECT status FROM panam.email_import_runs WHERE id = $1",
          [id],
        );
        return result.rows[0]!;
      });
    },

    sources(owner: string, run: string, offset: number) {
      return withOwner(db, owner, async (client) => {
        const { rows } = await client.query(
          `SELECT m.id, m.sender, m.subject, m.received_at AS "receivedAt", m.status,
             m.content_omitted AS "contentOmitted", m.omitted_attachments AS "omittedAttachments",
             matches.associations,
             (SELECT coalesce(jsonb_agg(jsonb_build_object('id', id, 'filename', filename) ORDER BY filename, id), '[]')
              FROM panam.email_import_attachments WHERE message_id = m.id) AS attachments
           FROM (
             SELECT a.message_id, jsonb_agg(jsonb_build_object('ruleId', t.rule_id, 'kind', t.kind, 'targetId', t.target_id)
                                           ORDER BY t.rule_id) AS associations
             FROM panam.email_import_matches a JOIN panam.email_import_tasks t USING (owner_id, run_id, rule_id)
             WHERE a.run_id = $1 GROUP BY a.message_id
           ) matches JOIN panam.email_import_messages m ON m.id = matches.message_id
           ORDER BY m.received_at DESC, m.id DESC LIMIT $2 OFFSET $3`,
          [run, sourcePage + 1, offset],
        );
        return { sources: rows.slice(0, sourcePage), more: rows.length > sourcePage };
      });
    },

    attachment(owner: string, id: string) {
      return withOwner(db, owner, async (client) => {
        const {
          rows: [file],
        } = await client.query<{ filename: string; bytes: Buffer; sha256: string }>(
          "SELECT filename, bytes, sha256 FROM panam.email_import_attachments WHERE id = $1",
          [id],
        );
        if (!file) throw new HttpError(404, "Attachment not found.");
        if (digest(file.bytes) !== file.sha256)
          throw new HttpError(503, "Attachment integrity check failed.");
        return file;
      });
    },

    body(owner: string, id: string) {
      return withOwner(db, owner, async (client) => {
        const {
          rows: [message],
        } = await client.query<{ body: string | null }>(
          "SELECT body FROM panam.email_import_messages WHERE id = $1",
          [id],
        );
        if (!message) throw new HttpError(404, "Message not found.");
        return message.body;
      });
    },
  };
}
