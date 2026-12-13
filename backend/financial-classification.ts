/**
 * FI2.3.2 — independent classification of staged Gmail message content and
 * individual attachments.
 *
 * Read-only preparation for the existing specialized reviews. Deterministic
 * only: existing parser evidence, no AI, no external classification service,
 * no Gmail access, no persistence, no schema change.
 *
 * Classification must never:
 * - create ledger transactions or modify account balances;
 * - approve statement lines or create review records (transaction reviews stay
 *   lazily created by the existing review flow; statement/investment sources
 *   stay created by their existing `source` endpoints);
 * - change investment quantities, create acquisition lots, or post
 *   purchase/sale/dividend operations.
 *
 * A message keeps its existing rule associations; a protected attachment never
 * blocks classification of its sibling attachments (each is classified
 * independently from already-staged bytes).
 */
import type { Pool } from "pg";
import { z } from "zod";

import { extractEmailTransaction } from "../src/domain/import/emailTransaction";
import {
  classifyDocumentText,
  emailContentKind,
  type GmailDocumentClassification,
} from "../src/domain/import/gmailClassification";
import { emailExtraction } from "../src/lib/transaction-email-review";
import { HttpError } from "./auth";
import { withOwner } from "./db";
import { extractStatementPdf } from "./pdf-text";
import { digest } from "./workspace";

const attachmentRow = z.object({
  id: z.string(),
  filename: z.string(),
  bytes: z.instanceof(Buffer),
  sha256: z.string(),
});

const associationRow = z.object({
  ruleId: z.string(),
  kind: z.enum(["transaction", "statement", "demat"]),
  targetId: z.string().nullable(),
});

export function financialClassification(db: Pool) {
  return {
    /** Classify one staged message's content and each of its attachments. Read-only. */
    async message(owner: string, messageId: string) {
      return withOwner(db, owner, async (client) => {
        const message = (
          await client.query<{
            id: string;
            gmail_id: string;
            sender: string;
            subject: string;
            received_at: Date;
            body: string | null;
            body_format: "plain" | "html" | null;
            content_omitted: boolean;
            omitted_attachments: number;
          }>(
            `SELECT id,gmail_id,sender,subject,received_at,body,body_format,content_omitted,omitted_attachments
             FROM panam.email_import_messages WHERE id=$1`,
            [messageId],
          )
        ).rows[0];
        if (!message) throw new HttpError(404, "Staged message not found.");

        const associations = (
          await client.query(
            `SELECT DISTINCT t.rule_id AS "ruleId", t.kind, t.target_id::text AS "targetId"
             FROM panam.email_import_matches x
             JOIN panam.email_import_tasks t USING (owner_id, run_id, rule_id)
             WHERE x.owner_id=$1 AND x.message_id=$2 ORDER BY t.rule_id`,
            [owner, messageId],
          )
        ).rows.map((row) => associationRow.parse(row));

        // Same validity gate as the transaction email review: only an
        // extraction that passes the published schema counts as transaction
        // evidence; parser failures keep the content reviewable, not "none".
        let extraction: z.infer<typeof emailExtraction> | null = null;
        if (message.body) {
          try {
            extraction = emailExtraction.parse(
              extractEmailTransaction(
                message.sender,
                message.subject,
                message.body,
                message.body_format,
              ),
            );
          } catch {
            extraction = null;
          }
        }
        const evidence = extraction
          ? {
              parser: extraction.parser,
              type: extraction.type,
              direction: extraction.direction,
              amountMinor: extraction.money?.paise ?? extraction.billingPaise,
              localDate: extraction.localDate,
              time: extraction.time,
              merchant: extraction.merchant,
              reference: extraction.reference,
              referenceKind: extraction.referenceKind,
              restriction: extraction.restriction,
            }
          : null;
        const contentKind = emailContentKind({
          contentOmitted: message.content_omitted,
          hasBody: message.body !== null,
          evidence: evidence && {
            direction: evidence.direction,
            amountMinor: evidence.amountMinor,
            restriction: evidence.restriction,
          },
        });
        const content = {
          kind: contentKind,
          // Evidence is only meaningful when it justified the classification.
          ...(contentKind === "transaction" && evidence && { evidence }),
        };

        const files = (
          await client.query(
            "SELECT id,filename,bytes,sha256 FROM panam.email_import_attachments WHERE message_id=$1 ORDER BY filename,id",
            [messageId],
          )
        ).rows.map((row) => attachmentRow.parse(row));

        const attachments = [];
        for (const file of files) {
          if (digest(file.bytes) !== file.sha256)
            throw new HttpError(503, "Attachment integrity check failed.");
          attachments.push({
            id: file.id,
            filename: file.filename,
            classification: await classifyAttachmentBytes(file.bytes),
            // Existing review entry points for this staged attachment. Statement
            // review from Gmail staging requires a statement-kind rule match
            // (existing contract); investment review accepts any owned staged
            // attachment (existing behavior). Eligibility never depends on the
            // classification, so unknown/protected items stay reviewable.
            review: {
              statement: associations.some((association) => association.kind === "statement"),
              investment: true,
            },
          });
        }

        return {
          message: {
            id: message.id,
            gmailId: message.gmail_id,
            sender: message.sender,
            subject: message.subject,
            receivedAt: message.received_at.toISOString(),
            contentOmitted: message.content_omitted,
            omittedAttachments: message.omitted_attachments,
          },
          associations,
          content,
          reviewPaths: {
            // Existing gate: the transaction review lists messages with at least
            // one transaction-kind rule association.
            transactionContent: associations.some((association) => association.kind === "transaction"),
          },
          attachments,
        };
      });
    },
  };
}

/**
 * Deterministic attachment classification from staged bytes. A password is
 * never guessed and none is attempted: a password-protected document stays
 * `protected` (unlock flows through the existing FI2.5 vault + proofs after
 * the attachment is staged into a review source). A protected document never
 * claims a statement/investment type.
 */
async function classifyAttachmentBytes(
  bytes: Buffer,
): Promise<GmailDocumentClassification | { kind: "protected" }> {
  const pdf = await extractStatementPdf(bytes);
  if (pdf.status === "ok") return classifyDocumentText(pdf.text);
  if (pdf.status === "malformed") return { kind: "unknown", reason: "malformed" };
  // password-required (or incorrect-password, which cannot occur because no
  // password is ever attempted here): the document stays locked, so no
  // statement/investment type is claimed.
  return { kind: "protected" };
}
