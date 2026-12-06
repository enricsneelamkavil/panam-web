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
  list(): Promise<ImportCandidate[]>;
  listByBatch(batchId: string): Promise<ImportCandidate[]>;
  createBatch(batch: Omit<ImportBatch, "id"> & { id?: string }): Promise<ImportBatch>;
  createCandidate(
    candidate: Omit<ImportCandidate, "id" | "createdAt"> & { id?: string; createdAt?: number },
  ): Promise<ImportCandidate>;
  setStatus(id: string, status: ImportCandidateStatus): Promise<ImportCandidate | null>;
};

export function importCandidatesRepository(ctx: RepoContext): ImportCandidatesRepository {
  return {
    list: () => ctx.db.importCandidates.toArray(),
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
    async setStatus(id, status) {
      return write(ctx, async () => {
        const existing = await ctx.db.importCandidates.get(id);
        if (!existing) return null;
        const row = { ...existing, status };
        await ctx.db.importCandidates.put(row);
        return row;
      });
    },
  };
}
