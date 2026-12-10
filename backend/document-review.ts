import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { HttpError } from "./auth";

type ReviewTable = "statement_imports" | "investment_imports";

export async function readDocumentReview(client: PoolClient, table: ReviewTable, id: string) {
  const statement = (
    await client.query<{
      metadata: Record<string, unknown>;
      source_deleted_at: Date | null;
      revision: string;
    }>(
      `SELECT metadata,source_deleted_at,coalesce(metadata->>'reviewRevision',id::text) AS revision FROM panam.${table} WHERE id=$1`,
      [id],
    )
  ).rows[0];
  if (!statement)
    throw new HttpError(
      404,
      table === "statement_imports" ? "Statement not found." : "Investment source not found.",
    );
  return statement;
}

export function checkReviewRevision(
  actual: string,
  expected: string,
  label: "Statement" | "Investment",
) {
  if (actual !== expected)
    throw new HttpError(409, `${label} review changed. Refresh and review it again.`);
}

export async function writeReviewMetadata(
  client: PoolClient,
  table: ReviewTable,
  id: string,
  metadata: Record<string, unknown>,
) {
  const revision = randomUUID();
  await client.query(`UPDATE panam.${table} SET metadata=$2 WHERE id=$1`, [
    id,
    { ...metadata, reviewRevision: revision },
  ]);
  return revision;
}

export function sourcePositionKey(line: Record<string, unknown>) {
  return typeof line.sourceLine === "number" &&
    Number.isSafeInteger(line.sourceLine) &&
    line.sourceLine > 0 &&
    typeof line.sourceText === "string" &&
    line.sourceText.trim()
    ? JSON.stringify([line.sourceLine, line.sourceText])
    : null;
}

export function uniqueSources<T>(rows: readonly T[], keyOf: (row: T) => string | null) {
  const matches = new Map<string, T | null>();
  for (const row of rows) {
    const key = keyOf(row);
    if (key) matches.set(key, matches.has(key) ? null : row);
  }
  return matches;
}
