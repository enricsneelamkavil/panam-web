import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";

import { parseStatementDocument } from "../src/domain/import/statementDocument";
import type { StatementLineItem } from "../src/domain/import/statementReconciler";
import type {
  SectionReview,
  StatementSectionReview,
  StatementSourceIdentity,
} from "../src/lib/statement-review";
import { HttpError } from "./auth";
import { extractStatementPdf } from "./pdf-text";
import { digest } from "./workspace";

export type StoredSection = StatementSectionReview & { approvalHash?: string };
type Sections = Omit<SectionReview, "sections"> & {
  sections: StoredSection[];
  extractionVerified?: true;
};
type VerifiedRow = Pick<
  StatementLineItem,
  "amountMinor" | "isCredit" | "localDate" | "sourceLine"
> & {
  referenceHash?: string;
};
type SourceReview = { textDigest?: string } & (
  { mode: "single"; identity: StatementSourceIdentity; verifiedRows?: VerifiedRow[] } | Sections
);
const incompleteWarning =
  "Some pages could not be fully extracted. This document remains in review.";

export function statementReferenceHash(text: string | undefined) {
  const raw = text?.match(
    /\b(?:UPI\s+(?:ref(?:erence)?|txn\s+id)|UTR|RRN)\b[ .:]*(?:no\.?|number|code|id)?[ :#=-]*([A-Z0-9][A-Z0-9/-]{3,63})\b/i,
  )?.[1];
  return raw ? digest(raw.toUpperCase()) : undefined;
}
export const maxReviewLines = 2000;

export async function readStatementSource(client: PoolClient, id: string) {
  const row = (
    await client.query<{
      source_bytes: Buffer | null;
      attachment_id: string | null;
      source_deleted_at: Date | null;
      sha256: string;
    }>(
      "SELECT source_bytes,attachment_id,source_deleted_at,encode(sha256,'hex') sha256 FROM panam.statement_imports WHERE id=$1",
      [id],
    )
  ).rows[0];
  if (!row || row.source_deleted_at) throw new HttpError(404, "Statement source not found.");
  const bytes =
    row.source_bytes ??
    (row.attachment_id
      ? (
          await client.query<{ bytes: Buffer }>(
            "SELECT bytes FROM panam.email_import_attachments WHERE id=$1",
            [row.attachment_id],
          )
        ).rows[0]?.bytes
      : null);
  if (!bytes) throw new HttpError(404, "Statement source file is unavailable.");
  if (digest(bytes) !== row.sha256)
    throw new HttpError(503, "Statement attachment integrity check failed.");
  return bytes;
}

export async function readSourceReview(client: PoolClient, id: string) {
  const row = (
    await client.query<{
      section_review: SourceReview | null;
      message_id: string | null;
      source_deleted_at: Date | null;
    }>(
      "SELECT section_review,source_deleted_at,message_id FROM panam.statement_imports WHERE id=$1",
      [id],
    )
  ).rows[0];
  if (!row) throw new HttpError(404, "Statement source not found.");
  return row;
}

export async function writeSourceReview(client: PoolClient, id: string, review: SourceReview) {
  await client.query("UPDATE panam.statement_imports SET section_review=$2 WHERE id=$1", [
    id,
    review,
  ]);
}

function sourceEvidence(line: StatementLineItem) {
  return {
    amountMinor: line.amountMinor,
    isCredit: line.isCredit,
    localDate: line.localDate,
    sourceLine: line.sourceLine,
    description: line.description.slice(0, 500),
    ...(line.sourceText ? { sourceText: line.sourceText.slice(0, 5000) } : {}),
  };
}

/** Called while holding the owner workspace lock. Section membership is written once from PDF text. */
export async function persistStatementClassification(
  client: PoolClient,
  owner: string,
  id: string,
  text: string,
  incomplete = false,
): Promise<SourceReview> {
  const source = await readSourceReview(client, id);
  if (source.source_deleted_at) throw new HttpError(404, "Statement source not found.");
  // Match the earlier browser fingerprint for advisory review only. The bytes
  // still identify the document, and identical text can occur in distinct PDFs.
  const textDigest = incomplete ? undefined : digest(text.replace(/\r\n/g, "\n").trim());
  if (source.section_review?.mode === "sections") {
    const review = source.section_review;
    if (incomplete && !review.warnings.includes(incompleteWarning)) {
      review.warnings.push(incompleteWarning);
      delete review.extractionVerified;
      delete review.textDigest;
      for (const section of review.sections) {
        if (section.state === "pending" || section.state === "failed") {
          section.state = "unresolved";
          section.revision = randomUUID();
        }
      }
      await writeSourceReview(client, id, review);
    } else if (textDigest && (!review.extractionVerified || !review.textDigest)) {
      review.extractionVerified = true;
      review.textDigest ??= textDigest;
      await writeSourceReview(client, id, review);
    }
    return review;
  }
  if (source.section_review?.verifiedRows && textDigest) {
    if (!source.section_review.textDigest) {
      source.section_review.textDigest = textDigest;
      await writeSourceReview(client, id, source.section_review);
    }
    return source.section_review;
  }

  const parsed = parseStatementDocument(text, [], []);
  const sections = parsed.sections;
  if (
    !incomplete &&
    sections.length === 1 &&
    sections[0]!.boundaryReliable &&
    parsed.lines.length &&
    !parsed.unattributed.length &&
    parsed.lines.length <= maxReviewLines
  ) {
    const { institution, instrument, accountLastFour } = sections[0]!;
    const review = {
      mode: "single",
      ...(textDigest && { textDigest }),
      identity: { institution, instrument, accountLastFour },
      verifiedRows: parsed.lines.map(
        ({ amountMinor, isCredit, localDate, sourceLine, sourceText }) => {
          const referenceHash = statementReferenceHash(sourceText);
          return {
            amountMinor,
            isCredit,
            localDate,
            ...(sourceLine === undefined ? {} : { sourceLine }),
            ...(referenceHash ? { referenceHash } : {}),
          };
        },
      ),
    } as const;
    await writeSourceReview(client, id, review);
    return review;
  }

  const review: Sections & Pick<SourceReview, "textDigest"> = {
    mode: "sections",
    sections: [],
    warnings: incomplete ? [incompleteWarning] : [],
    ...(textDigest && { extractionVerified: true, textDigest }),
  };
  // A historical document-wide approval cannot be reliably assigned to a new section.
  // Preserve the old ledger links and block any further posting from this document.
  const imported = await client.query(
    "SELECT 1 FROM panam.statement_review_lines WHERE statement_id=$1 AND decision IS NOT NULL LIMIT 1",
    [id],
  );
  if (imported.rowCount) {
    review.warnings.push(
      "This document has earlier review decisions. Existing decisions are retained and further approval is unavailable.",
    );
  } else {
    // Replace derived legacy extraction, but retain owner-entered drafts as
    // unresolved history. They have no trustworthy account-section membership.
    await client.query(
      "DELETE FROM panam.statement_review_lines WHERE statement_id=$1 AND confirmed IS NULL",
      [id],
    );
    const {
      rows: [previous],
    } = await client.query<{ last: number | null }>(
      "SELECT max(ordinal) AS last FROM panam.statement_review_lines WHERE statement_id=$1",
      [id],
    );
    if (previous?.last != null)
      review.warnings.push("Earlier document-wide drafts are retained as unresolved rows.");
    if (parsed.lines.length > maxReviewLines || sections.length > 100) {
      review.warnings.push("This document exceeds the statement review limit.");
    } else {
      if (!parsed.lines.length)
        review.warnings.push("No transaction rows could be reliably extracted.");
      let ordinal = (previous?.last ?? -1) + 1;
      async function insert(line: StatementLineItem, sectionId: string | null) {
        const evidence = sourceEvidence(line);
        await client.query(
          "INSERT INTO panam.statement_review_lines(owner_id,statement_id,section_id,ordinal,fingerprint,extracted) VALUES($1,$2,$3,$4,$5,$6)",
          [owner, id, sectionId, ordinal++, digest(JSON.stringify(evidence)), evidence],
        );
      }
      for (const section of sections) {
        const {
          sectionId,
          lineRange,
          institution,
          instrument,
          accountLastFour,
          periodStart,
          periodEnd,
          openingBalance,
          closingBalance,
          warnings,
        } = section;
        const attributable = section.boundaryReliable;
        const sectionWarnings = [...warnings];
        if (
          attributable &&
          openingBalance !== null &&
          closingBalance !== null &&
          instrument === "bank"
        ) {
          const change = section.lines.reduce(
            (sum, line) => sum + BigInt(line.amountMinor) * (line.isCredit ? 1n : -1n),
            0n,
          );
          if (BigInt(openingBalance) + change !== BigInt(closingBalance))
            sectionWarnings.push(
              "Extracted credits and debits do not reconcile the section balances.",
            );
        }
        review.sections.push({
          sectionId,
          lineRange,
          institution,
          instrument,
          accountLastFour,
          periodStart,
          periodEnd,
          openingBalance,
          closingBalance,
          warnings: sectionWarnings,
          revision: randomUUID(),
          state: !incomplete && attributable && section.lines.length ? "pending" : "unresolved",
          targetAccountId: null,
          failure: null,
        });
        for (const line of section.lines) await insert(line, sectionId);
      }
      for (const line of parsed.unattributed) await insert(line, null);
    }
  }
  await writeSourceReview(client, id, review);
  return review;
}

/** Legacy clients can still submit a single-account review after the server reads the original. */
export async function requireLegacyStatement(client: PoolClient, owner: string, id: string) {
  const source = await readSourceReview(client, id);
  if (source.source_deleted_at)
    throw new HttpError(409, "Restore the source before reviewing this statement.");
  let review = source.section_review;
  if (!review || (review.mode === "single" && !review.verifiedRows)) {
    const extracted = await extractStatementPdf(await readStatementSource(client, id));
    if (extracted.status !== "ok")
      throw new HttpError(409, "Read or unlock the original statement before reviewing it.");
    review = await persistStatementClassification(
      client,
      owner,
      id,
      extracted.text,
      extracted.incomplete,
    );
  }
  if (review.mode !== "single")
    throw new HttpError(409, "Review this statement by its source account sections.");
  return review;
}
