import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { withTestDatabase } from "@/data/testing/harness";
import { createRepoContext } from "@/data/repositories/run";
import { importCandidatesRepository } from "@/data/repositories/import-candidates";
import type { RepoContext } from "@/data/repositories/run";
import { GmailPanel } from "./gmail-panel";

const mocks = vi.hoisted(() => ({ context: null as RepoContext | null }));
vi.mock("@/state/use-repo-context", () => ({ useRepoContext: () => mocks.context }));
vi.mock("./google-connection-panel", () => ({
  GoogleConnectionPanel: () => null,
  GOOGLE_GMAIL_SCOPE: "fixture",
}));
vi.mock("@/integrations/google-api", () => ({
  gmailQuery: () => "synthetic query",
  listGmailMessages: async () => [{ id: "message" }, { id: "another-message" }],
  getGmailMessage: async (_ctx: RepoContext, id: string) => id,
  extractGmailAttachments: (_message: string, messageId: string) => [
    {
      messageId,
      attachmentId: "attachment",
      filename: messageId + ".pdf",
    },
  ],
  getGmailAttachment: async () => new Uint8Array(),
}));
vi.mock("@/data/pdf", () => ({
  extractPdfWithOcr: async () => ({ text: "CAFE 2026-01-15 123.45 DR\nCAFE 2026-01-15 123.45 DR" }),
}));

it("skips a repeated attachment and keeps identical transactions from distinct source rows and messages", async () => {
  await withTestDatabase(async (db) => {
    mocks.context = createRepoContext(db);
    const view = render(<GmailPanel mode="statement" />);
    try {
      fireEvent.click(screen.getByRole("button", { name: "Fetch read-only" }));
      fireEvent.click(await screen.findByRole("button", { name: "message.pdf" }));
      await screen.findByText(/2 candidates/);
      expect(await db.importCandidates.count()).toBe(2);
      fireEvent.click(screen.getByRole("button", { name: "message.pdf" }));
      await waitFor(async () => {
        const repeated = screen.queryByText(/already processed/i);
        expect(Boolean(repeated) || (await db.importCandidates.count()) > 2).toBe(true);
      });
      expect(await db.importCandidates.count()).toBe(2);
      expect(await db.importBatches.count()).toBe(1);
      fireEvent.click(screen.getByRole("button", { name: "another-message.pdf" }));
      await waitFor(() => expect(db.importCandidates.count()).resolves.toBe(4));
      expect((await db.importCandidates.toArray()).map((row) => row.fingerprint).sort()).toEqual([
        "gmail|another-message|attachment|0",
        "gmail|another-message|attachment|1",
        "gmail|message|attachment|0",
        "gmail|message|attachment|1",
      ]);
    } finally {
      view.unmount();
      mocks.context = null;
    }
  });
});

it.each(["gmail|message|attachment", "gmail|message|attachment|7"])(
  "recognizes an existing fingerprint %s",
  async (fingerprint) => {
    await withTestDatabase(async (db) => {
      const ctx = createRepoContext(db);
      const repo = importCandidatesRepository(ctx);
      const batch = await repo.createBatch({
        kind: "statement",
        status: "review",
        createdAt: ctx.now(),
        sourceLabel: "gmail-readonly",
      });
      await repo.createCandidate({
        batchId: batch.id,
        kind: "transaction",
        status: "rejected",
        fingerprint,
        payload: {},
      });
      mocks.context = ctx;
      const view = render(<GmailPanel mode="statement" />);
      try {
        fireEvent.click(screen.getByRole("button", { name: "Fetch read-only" }));
        fireEvent.click(await screen.findByRole("button", { name: "message.pdf" }));
        await waitFor(() =>
          expect(screen.getByRole("status")).toHaveTextContent("already processed"),
        );
        expect((await db.importCandidates.toArray()).map((row) => row.fingerprint)).toEqual([
          fingerprint,
        ]);
        expect(await db.importBatches.count()).toBe(1);
      } finally {
        view.unmount();
        mocks.context = null;
      }
    });
  },
);
