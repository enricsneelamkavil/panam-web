/** Persisted review candidates; no automatic financial writes. */
import type {
  ImportBatch,
  ImportCandidate,
  ImportCandidateStatus,
} from "@/domain/models/supporting";

import { newId } from "@/lib/ids";
import type { RepoContext } from "./run";
import { write } from "./run";

export type ImportCandidatesRepository = {
  get(id: string): Promise<ImportCandidate | undefined>;
  getBatch(id: string): Promise<ImportBatch | undefined>;
  list(): Promise<ImportCandidate[]>;
  listStatementCandidates(): Promise<ImportCandidate[]>;
  listByFingerprintPrefix(prefix: string): Promise<ImportCandidate[]>;
  listByBatch(batchId: string): Promise<ImportCandidate[]>;
  createBatch(batch: Omit<ImportBatch, "id"> & { id?: string }): Promise<ImportBatch>;
  createCandidate(
    candidate: Omit<ImportCandidate, "id" | "createdAt"> & { id?: string; createdAt?: number },
  ): Promise<ImportCandidate>;
  setStatementCategory(id: string, categoryId: string): Promise<ImportCandidate>;
  setStatus(id: string, status: ImportCandidateStatus): Promise<ImportCandidate | null>;
  recordApproval(id: string, transactionId: string): Promise<void>;
};

export function approvedTransactionId(candidate: ImportCandidate): string | undefined {
  const { payload } = candidate;
  if (candidate.status !== "accepted" || !payload || typeof payload !== "object") return;
  if ("approvedTransactionId" in payload && typeof payload.approvedTransactionId === "string")
    return payload.approvedTransactionId;
}

export function importCandidatesRepository(ctx: RepoContext): ImportCandidatesRepository {
  return {
    get: (id) => ctx.db.importCandidates.get(id),
    getBatch: (id) => ctx.db.importBatches.get(id),
    list: () => ctx.db.importCandidates.toArray(),
    listStatementCandidates: () =>
      ctx.db.transaction("r", ctx.db.importBatches, ctx.db.importCandidates, async () => {
        const batches = await ctx.db.importBatches.filter(({ kind }) => kind === "statement").primaryKeys();
        return ctx.db.importCandidates.where("batchId").anyOf(batches).toArray();
      }),
    listByFingerprintPrefix: (prefix) =>
      ctx.db.importCandidates.where("fingerprint").startsWith(prefix).toArray(),
    listByBatch: (batchId) => ctx.db.importCandidates.where("batchId").equals(batchId).toArray(),
    async createBatch(batch) {
      return write(ctx, async () => {
        const row: ImportBatch = { ...batch, id: batch.id ?? newId() };
        await ctx.db.importBatches.put(row);
        return row;
      });
    },
    async createCandidate(candidate) {
      return write(ctx, async () => {
        const row: ImportCandidate = {
          ...candidate,
          id: candidate.id ?? newId(),
          createdAt: candidate.createdAt ?? ctx.now(),
        };
        await ctx.db.importCandidates.put(row);
        return row;
      });
    },
    async setStatementCategory(id, categoryId) {
      return write(ctx, async () => {
        const candidate = await ctx.db.importCandidates.get(id);
        if (
          !candidate ||
          !["pending", "edited"].includes(candidate.status) ||
          (await ctx.db.importBatches.get(candidate.batchId))?.kind !== "statement" ||
          !candidate.payload ||
          typeof candidate.payload !== "object"
        )
          throw new Error("Choose a pending statement entry.");
        const category = await ctx.db.categories.get(categoryId);
        if (!category || category.deletedAt != null)
          throw new Error("Choose an existing category.");
        const updated: ImportCandidate = {
          ...candidate,
          status: "edited",
          payload: { ...candidate.payload, categoryId },
        };
        await ctx.db.importCandidates.put(updated);
        return updated;
      });
    },
    async setStatus(id, status) {
      return write(ctx, async () => {
        const existing = await ctx.db.importCandidates.get(id);
        if (!existing) return null;
        if (approvedTransactionId(existing)) return existing;
        const row = { ...existing, status };
        await ctx.db.importCandidates.put(row);
        return row;
      });
    },
    async recordApproval(id, transactionId) {
      await write(ctx, async () => {
        const candidate = await ctx.db.importCandidates.get(id);
        if (!candidate || (candidate.status !== "pending" && candidate.status !== "edited"))
          throw new Error("Candidate is not pending review.");
        const { payload } = candidate;
        if (!payload || typeof payload !== "object")
          throw new Error("Candidate payload failed structured validation.");
        await ctx.db.importCandidates.put({
          ...candidate,
          status: "accepted",
          payload: { ...payload, approvedTransactionId: transactionId },
        });
      });
    },
  };
}
