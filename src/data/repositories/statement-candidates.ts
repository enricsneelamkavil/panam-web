import type { ParsedStatementDocument, StatementSection } from "@/domain/import/statementDocument";
import {
  candidateForLine,
  isStatementLineMatched,
  type StatementLineItem,
} from "@/domain/import/statementReconciler";

import { importCandidatesRepository } from "./import-candidates";
import { newId } from "@/lib/ids";
import type { RepoContext } from "./run";
import { runUnitOfWork } from "./unit-of-work";

export async function prepareLocalStatementSection(
  ctx: RepoContext,
  document: ParsedStatementDocument,
  sectionId: string,
  source: string,
  // contentDigest is the SHA-256 of the ORIGINAL FILE BYTES (authoritative document
  // identity), not the SHA-256 of extracted text. Distinct PDFs with identical extracted
  // text must keep distinct source identity and distinct review fingerprints.
  contentDigest: string,
  accountId: string,
  legacyTextDigest?: string,
) {
  const section = document.sections.find((item) => item.sectionId === sectionId);
  if (
    !section?.boundaryReliable ||
    !section.lines.length ||
    section.lines.some(
      ({ sourceLine }) =>
        sourceLine === undefined ||
        sourceLine < section.lineRange.start ||
        sourceLine >= section.lineRange.end,
    )
  )
    throw new Error("Only rows attributed to this account section can be prepared.");
  return prepareStatementCandidates(ctx, section.lines, source, {
    sectionId: section.sectionId,
    contentDigest,
    legacyTextDigest,
    accountId,
    instrument: section.instrument,
  });
}

export async function prepareStatementCandidates(
  ctx: RepoContext,
  lines: readonly StatementLineItem[],
  source: string,
  section?: {
    sectionId: string;
    // SHA-256 of original file bytes — authoritative document identity.
    contentDigest: string;
    legacyTextDigest?: string | undefined;
    accountId: string;
    instrument: StatementSection["instrument"];
  },
): Promise<{ possibleMatches: number; created: string[] }> {
  return runUnitOfWork(ctx, async (uow) => {
    const repo = importCandidatesRepository(uow.ctx);
    const [accounts, transactions] = await Promise.all([
      uow.accounts.list(),
      uow.transactions.list(),
    ]);
    if (
      section &&
      !accounts.some(
        (account) =>
          account.id === section.accountId &&
          account.deletedAt == null &&
          (account.type === "bank" || account.type === "creditCard") &&
          (!section.instrument || account.type === section.instrument),
      )
    )
      throw new Error("Choose an existing account compatible with this section.");
    const fingerprintPrefix = section
      ? `statement-section:${section.contentDigest}:${section.sectionId}:`
      : null;
    const existing = fingerprintPrefix
      ? new Map(
          (await repo.listByFingerprintPrefix(fingerprintPrefix)).map((item) => [
            item.fingerprint,
            item,
          ]),
        )
      : new Map();
    if (
      [...existing.values()].some(
        (item) =>
          !item.payload ||
          typeof item.payload !== "object" ||
          !("sectionTargetAccountId" in item.payload) ||
          item.payload.sectionTargetAccountId !== section?.accountId,
      )
    )
      throw new Error("This section is already assigned to another account in the review queue.");
    const legacyPrefix =
      section?.legacyTextDigest && section.legacyTextDigest !== section.contentDigest
        ? `statement-section:${section.legacyTextDigest}:${section.sectionId}:`
        : undefined;
    const earlier = new Set(
      legacyPrefix
        ? (await repo.listByFingerprintPrefix(legacyPrefix))
            .filter((candidate) => candidate.status === "accepted")
            .map((candidate) => candidate.fingerprint)
        : [],
    );
    const created: string[] = [];
    let possibleMatches = 0;
    let batch: Awaited<ReturnType<typeof repo.createBatch>> | undefined;
    const sourceAccount = section
      ? accounts.filter((item) => item.id === section.accountId)
      : accounts;
    const ledger = section
      ? transactions.filter(
          (item) => item.accountId === section.accountId || item.toAccountId === section.accountId,
        )
      : transactions;
    for (const [index, line] of lines.entries()) {
      const fingerprint = fingerprintPrefix
        ? `${fingerprintPrefix}${index}`
        : `${source}|${line.localDate}|${line.amountMinor}|${line.isCredit}|${line.description}|${index}`;
      if (existing.has(fingerprint)) continue;
      batch ??= await repo.createBatch({
        kind: "statement",
        status: "review",
        createdAt: ctx.now(),
        sourceLabel: source,
      });
      const confidenceNotes: string[] = [];
      if (line.sourceLine !== undefined) confidenceNotes.push(`Source line ${line.sourceLine}`);
      const legacyFingerprint = legacyPrefix ? `${legacyPrefix}${index}` : undefined;
      if (legacyFingerprint && earlier.has(legacyFingerprint))
        confidenceNotes.push(
          "An earlier import used matching extracted text. Confirm whether this row is separate.",
        );
      if (
        (legacyFingerprint && earlier.has(legacyFingerprint)) ||
        isStatementLineMatched(line, ledger, sourceAccount)
      ) {
        possibleMatches += 1;
        confidenceNotes.push("Possible match in the ledger. Review the source before posting.");
      }
      const account = section
        ? undefined
        : accounts.find((row) => line.lastFourDigits && row.lastFourDigits === line.lastFourDigits);
      const { parsed, matchedRefundTransactionId } = candidateForLine(line, ledger);
      const id = newId();
      await repo.createCandidate({
        id,
        batchId: batch.id,
        kind: "transaction",
        status: "pending",
        fingerprint,
        payload: {
          rawText: line.sourceText ?? line.description,
          confidenceNotes,
          amountMinor: line.amountMinor,
          type: parsed.type,
          localDate: line.localDate,
          merchantName: line.description,
          note: line.description,
          ...(section
            ? {
                accountId: section.accountId,
                sectionId: section.sectionId,
                sectionTargetAccountId: section.accountId,
                ...(legacyFingerprint ? { legacyStatementFingerprint: legacyFingerprint } : {}),
                ...(section.instrument ? { sectionInstrument: section.instrument } : {}),
              }
            : account
              ? { accountId: account.id }
              : {}),
          ...(matchedRefundTransactionId
            ? { refundedTransactionId: matchedRefundTransactionId }
            : {}),
        },
      });
      created.push(id);
    }
    return { possibleMatches, created };
  });
}
