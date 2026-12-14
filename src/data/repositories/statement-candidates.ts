import {
  candidateForLine,
  isStatementLineMatched,
  type StatementLineItem,
} from "@/domain/import/statementReconciler";

import { importCandidatesRepository } from "./import-candidates";
import { newId } from "@/lib/ids";
import type { RepoContext } from "./run";
import { runUnitOfWork } from "./unit-of-work";

export async function prepareStatementCandidates(
  ctx: RepoContext,
  lines: readonly StatementLineItem[],
  source: string,
  sectionId: string | null = null,
): Promise<{ possibleMatches: number; created: string[] }> {
  return runUnitOfWork(ctx, async (uow) => {
    const repo = importCandidatesRepository(uow.ctx);
    const [accounts, transactions] = await Promise.all([
      uow.accounts.list(),
      uow.transactions.list(),
    ]);
    const batch = await repo.createBatch({
      kind: "statement",
      status: "review",
      createdAt: ctx.now(),
      sourceLabel: source,
    });
    let possibleMatches = 0;
    const created: string[] = [];
    for (const [index, line] of lines.entries()) {
      const confidenceNotes: string[] = [];
      if (line.sourceLine !== undefined) confidenceNotes.push(`Source line ${line.sourceLine}`);
      if (isStatementLineMatched(line, transactions, accounts)) {
        possibleMatches += 1;
        confidenceNotes.push("Possible match in the ledger. Review the source before posting.");
      }
      const account = accounts.find(
        (row) => line.lastFourDigits && row.lastFourDigits === line.lastFourDigits,
      );
      const { parsed, matchedRefundTransactionId } = candidateForLine(line, transactions);
      const id = newId();
      await repo.createCandidate({
        id,
        batchId: batch.id,
        kind: "transaction",
        status: "pending",
        fingerprint: `${source}|${line.localDate}|${line.amountMinor}|${line.isCredit}|${line.description}|${index}`,
        payload: {
          rawText: line.sourceText ?? line.description,
          confidenceNotes,
          amountMinor: line.amountMinor,
          type: parsed.type,
          localDate: line.localDate,
          merchantName: line.description,
          note: line.description,
          ...(account ? { accountId: account.id } : {}),
          ...(sectionId ? { sectionId } : {}),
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
