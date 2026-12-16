import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { StatementImportScreen } from "./statement-import-screen";
import type { ParsedStatementDocument } from "@/domain/import/statementDocument";
import type { StatementSection } from "@/domain/import/statementDocument";
import type { RepoContext } from "@/data/repositories/run";

import { createTestDatabase } from "@/data/testing/harness";
import { cloudDatabaseName } from "@/data/repositories/sync-outbox";
import { createRepoContext } from "@/data/repositories/run";

const repoContext = vi.hoisted(() => ({ current: null as RepoContext | null }));
const extractPdf = vi.hoisted(() => ({ current: vi.fn() }));
const listByKind = vi.hoisted(() => ({ current: vi.fn() }));
const getSecret = vi.hoisted(() => ({ current: vi.fn() }));

vi.mock("@/state/use-repo-context", () => ({ useRepoContext: () => repoContext.current }));
vi.mock("@/data/pdf", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/data/pdf")>();
  return {
    ...actual,
    extractPdfWithOcr: (...args: unknown[]) => extractPdf.current(...args),
  };
});
vi.mock("@/data/secrets/aes", () => ({
  secretsService: () => ({ listByKind: listByKind.current, get: getSecret.current }),
}));
const parseStatementDoc = vi.hoisted(() => ({ current: vi.fn() }));
vi.mock(
  "@/domain/import/statementDocument",
  () => ({ parseStatementDocument: (...args: unknown[]) => parseStatementDoc.current(...args) }),
);

const ACCOUNT_ID = "bank-1";
const ACCOUNT_ID2 = "bank-2";

async function setupRepo(ownerId?: string) {
  const test = await createTestDatabase(ownerId ? { name: cloudDatabaseName(ownerId) } : {});
  const db = test.db;
  await db.accounts.add({
    id: ACCOUNT_ID,
    type: "bank",
    name: "Savings",
    balanceMinor: 0,
    createdAt: 0,
    updatedAt: 0,
    deviceId: "test",
  });
  await db.accounts.add({
    id: ACCOUNT_ID2,
    type: "creditCard",
    name: "Card",
    balanceMinor: 0,
    createdAt: 0,
    updatedAt: 0,
    deviceId: "test",
  });
  repoContext.current = createRepoContext(db, { now: () => 0 });
  return test;
}

function section(overrides: Partial<StatementSection> = {}): StatementSection {
  return {
    sectionId: overrides.sectionId ?? "section-1",
    lineRange: { start: 1, end: 2 },
    institution: overrides.institution ?? "HDFC Bank",
    accountLastFour: overrides.accountLastFour ?? "1234",
    instrument: overrides.instrument ?? "bank",
    boundaryReliable: overrides.boundaryReliable ?? true,
    periodStart: "2026-01-01",
    periodEnd: "2026-01-31",
    openingBalance: 100000,
    closingBalance: 90000,
    lines: [],
    fieldProvenance: {},
    rejected: [],
    discrepancies: [],
    warnings: [],
    format: "general",
    ...overrides,
  };
}

function parsedDocument(sections: StatementSection[]): ParsedStatementDocument {
  return {
    facts: {
      institution: "HDFC Bank",
      accountLastFour: "1234",
      statementDate: "2026-01-31",
      periodStart: "2026-01-01",
      periodEnd: "2026-01-31",
      openingBalance: 100000,
      closingBalance: 90000,
      totalDue: null,
      minimumDue: null,
      dueDate: null,
      creditLimit: null,
      availableCredit: null,
      rewardPoints: null,
      emiSummary: null,
      currency: "INR",
    },
    fieldProvenance: {} as ParsedStatementDocument["fieldProvenance"],
    lines: [],
    rejected: [],
    matchedCount: 0,
    discrepancies: [],
    format: "general",
    sections,
    unattributed: [],
  };
}

const pdfResult = {
  text: "synthetic statement text",
  pageCount: 1,
  hasExtractableText: true,
  chunks: ["synthetic statement text"],
  encrypted: false,
};

describe("FI2.9 multiple-PDF batch import", () => {
  beforeEach(() => {
    listByKind.current.mockResolvedValue([]);
    getSecret.current.mockResolvedValue({
      ok: false,
      error: { kind: "not-found", code: "secret.not-found", message: "No saved credential." },
    });
  });
  afterEach(() => {
    vi.resetAllMocks();
    repoContext.current = null;
  });

  it("processes a single PDF and leaves it ready for review", async () => {
    const test = await setupRepo();
    try {
      extractPdf.current.mockResolvedValue(pdfResult);
      parseStatementDoc.current.mockReturnValue(parsedDocument([section()]));

      render(<StatementImportScreen />);
      const input = screen.getByLabelText(/PDF statements/i);
      const file = new File(["synthetic"], "single.pdf", { type: "application/pdf" });
      fireEvent.change(input, { target: { files: [file] } });

      await waitFor(() => expect(screen.getByText("single.pdf")).toBeInTheDocument());
      await waitFor(() =>
        expect(screen.getByText(/Ready for review/)).toBeInTheDocument(),
      );
    } finally {
      await test.destroy();
    }
  });

  it("keeps partial extraction visible and blocks section preparation", async () => {
    const test = await setupRepo();
    try {
      extractPdf.current.mockResolvedValue({ ...pdfResult, incomplete: true });
      parseStatementDoc.current.mockReturnValue(
        parsedDocument([
          section({
            lines: [
              {
                localDate: "2026-01-05",
                amountMinor: 1_000,
                isCredit: false,
                description: "Cafe",
                sourceLine: 1,
              },
            ],
          }),
        ]),
      );

      render(<StatementImportScreen />);
      const file = new File(["partial"], "partial.pdf", { type: "application/pdf" });
      fireEvent.change(screen.getByLabelText(/PDF statements/i), { target: { files: [file] } });

      expect(
        await screen.findByText(/Some pages could not be fully extracted/i),
      ).toBeInTheDocument();
      fireEvent.change(screen.getByLabelText(/Post to account/i), {
        target: { value: ACCOUNT_ID },
      });
      expect(screen.getByRole("button", { name: /prepare/i })).toBeDisabled();
      expect(await test.db.importCandidates.count()).toBe(0);
    } finally {
      await test.destroy();
    }
  });

  it("processes multiple unprotected PDFs independently", async () => {
    const test = await setupRepo();
    try {
      extractPdf.current.mockResolvedValue(pdfResult);
      parseStatementDoc.current.mockReturnValue(parsedDocument([section()]));

      render(<StatementImportScreen />);
      const input = screen.getByLabelText(/PDF statements/i);
      const a = new File(["a"], "a.pdf", { type: "application/pdf" });
      const b = new File(["b"], "b.pdf", { type: "application/pdf" });
      fireEvent.change(input, { target: { files: [a, b] } });

      await waitFor(() => expect(screen.getByText("a.pdf")).toBeInTheDocument());
      await waitFor(() => expect(screen.getByText("b.pdf")).toBeInTheDocument());
      await waitFor(() => {
        expect(screen.getAllByText(/Ready for review/)).toHaveLength(2);
      });
      expect(extractPdf.current).toHaveBeenCalledTimes(2);
    } finally {
      await test.destroy();
    }
  });

  it("keeps one locked document from blocking ready siblings", async () => {
    const test = await setupRepo();
    try {
      // Files processed in selection order: [locked, open]. Locked is
      // password-protected (real PasswordException), open succeeds.
      const passwordErr = new Error("need password") as Error & { code?: number };
      passwordErr.name = "PasswordException";
      passwordErr.code = 1;
      extractPdf.current
        .mockRejectedValueOnce(passwordErr)
        .mockResolvedValueOnce(pdfResult);
      parseStatementDoc.current.mockReturnValue(parsedDocument([section()]));
      listByKind.current.mockResolvedValue([]);
      getSecret.current.mockRejectedValue(new Error("no saved credential"));

      render(<StatementImportScreen />);
      const input = screen.getByLabelText(/PDF statements/i);
      const locked = new File(["x"], "locked.pdf", { type: "application/pdf" });
      const open = new File(["y"], "open.pdf", { type: "application/pdf" });
      fireEvent.change(input, { target: { files: [locked, open] } });

      await waitFor(() => expect(screen.getByText("open.pdf")).toBeInTheDocument());
      await waitFor(() => {
        expect(screen.getAllByText(/Ready for review/)).toHaveLength(1);
      });
      expect(screen.getByText("locked.pdf")).toBeInTheDocument();
      await waitFor(() => expect(screen.getByText("Password required")).toBeInTheDocument());
    } finally {
      await test.destroy();
    }
  });

  it("reuses a saved password for compatible documents in one batch", async () => {
    const test = await setupRepo();
    try {
      extractPdf.current.mockResolvedValue(pdfResult);
      parseStatementDoc.current.mockReturnValue(parsedDocument([section()]));
      listByKind.current.mockResolvedValue([
        { id: "s1", kind: "pdfStatement", refId: "stmt", ciphertext: new ArrayBuffer(0), iv: new ArrayBuffer(0) },
      ]);
      getSecret.current.mockResolvedValue({ ok: true, value: "shared" });

      render(<StatementImportScreen />);
      const input = screen.getByLabelText(/PDF statements/i);
      const f1 = new File(["1"], "stmt.pdf", { type: "application/pdf" });
      const f2 = new File(["2"], "stmt copy.pdf", { type: "application/pdf" });
      fireEvent.change(input, { target: { files: [f1, f2] } });

      await waitFor(() => {
        expect(screen.getAllByText(/Ready for review/)).toHaveLength(2);
      });
    } finally {
      await test.destroy();
    }
  });

  it("does not duplicate a session when the same file is selected twice", async () => {
    const test = await setupRepo();
    try {
      extractPdf.current.mockResolvedValue(pdfResult);
      parseStatementDoc.current.mockReturnValue(parsedDocument([section()]));

      render(<StatementImportScreen />);
      const input = screen.getByLabelText(/PDF statements/i);
      const file = new File(["dup"], "dup.pdf", { type: "application/pdf" });
      fireEvent.change(input, { target: { files: [file] } });
      await waitFor(() => expect(screen.getAllByText("dup.pdf")).toHaveLength(1));

      fireEvent.change(input, { target: { files: [file] } });
      await waitFor(() => expect(screen.getAllByText("dup.pdf")).toHaveLength(1));
    } finally {
      await test.destroy();
    }
  });

  it("retries a failed document without affecting a ready sibling", async () => {
    const test = await setupRepo();
    try {
      // [bad, good]: bad fails, good succeeds, retry bad succeeds.
      extractPdf.current
        .mockRejectedValueOnce(new Error("corrupt"))
        .mockResolvedValueOnce(pdfResult)
        .mockResolvedValueOnce(pdfResult);
      parseStatementDoc.current.mockReturnValue(parsedDocument([section()]));

      render(<StatementImportScreen />);
      const input = screen.getByLabelText(/PDF statements/i);
      const bad = new File(["bad"], "bad.pdf", { type: "application/pdf" });
      const good = new File(["good"], "good.pdf", { type: "application/pdf" });
      fireEvent.change(input, { target: { files: [bad, good] } });

      await waitFor(() => expect(screen.getAllByText(/Ready for review/)).toHaveLength(1));
      expect(screen.getByText("bad.pdf")).toBeInTheDocument();

      await waitFor(() => expect(screen.getAllByText("Retry").length).toBeGreaterThanOrEqual(1));
      const retryButtons = screen.getAllByText("Retry");
      await fireEvent.click(retryButtons[0]!);
      await waitFor(() => {
        expect(screen.getAllByText(/Ready for review/)).toHaveLength(2);
      });
    } finally {
      await test.destroy();
    }
  });

  it("keeps one malformed document from blocking valid siblings", async () => {
    const test = await setupRepo();
    try {
      // [empty, valid]: empty has no text, valid extracts.
      extractPdf.current
        .mockResolvedValueOnce({ ...pdfResult, hasExtractableText: false })
        .mockResolvedValueOnce(pdfResult);
      parseStatementDoc.current.mockReturnValue(parsedDocument([section()]));

      render(<StatementImportScreen />);
      const input = screen.getByLabelText(/PDF statements/i);
      const empty = new File(["e"], "empty.pdf", { type: "application/pdf" });
      const valid = new File(["v"], "valid.pdf", { type: "application/pdf" });
      fireEvent.change(input, { target: { files: [empty, valid] } });

      await waitFor(() => expect(screen.getByText("valid.pdf")).toBeInTheDocument());
      await waitFor(() => {
        expect(screen.getAllByText(/No readable text/)).toHaveLength(1);
      });
      await waitFor(() => {
        expect(screen.getAllByText(/Ready for review/)).toHaveLength(1);
      });
    } finally {
      await test.destroy();
    }
  });

  it("preserves independent per-document account selection", async () => {
    const test = await setupRepo();
    try {
      extractPdf.current.mockResolvedValue(pdfResult);
      parseStatementDoc.current.mockReturnValue(
        parsedDocument([
          section({ sectionId: "section-1", accountLastFour: "1234" }),
          section({ sectionId: "section-2", accountLastFour: "5678", instrument: "creditCard" }),
        ]),
      );

      render(<StatementImportScreen />);
      const input = screen.getByLabelText(/PDF statements/i);
      const file = new File(["m"], "multi.pdf", { type: "application/pdf" });
      fireEvent.change(input, { target: { files: [file] } });

      await waitFor(() => expect(screen.getByText(/Ready for review/)).toBeInTheDocument());
      // Two independent account selectors, one per section.
      const selects = screen.getAllByLabelText(/Post to account/i);
      expect(selects).toHaveLength(2);
      fireEvent.change(selects[0]!, { target: { value: ACCOUNT_ID } });
      fireEvent.change(selects[1]!, { target: { value: ACCOUNT_ID2 } });
      await waitFor(() => {
        expect(screen.getByText("multi.pdf")).toBeInTheDocument();
      });
    } finally {
      await test.destroy();
    }
  });

  it("keeps same-name/same-size files with different content as distinct documents", async () => {
    const test = await setupRepo();
    try {
      extractPdf.current.mockResolvedValue(pdfResult);
      parseStatementDoc.current.mockReturnValue(parsedDocument([section()]));

      render(<StatementImportScreen />);
      const input = screen.getByLabelText(/PDF statements/i);
      const sameNameSizeA = new File([new Uint8Array([1, 2, 3, 4])], "dup.pdf", {
        type: "application/pdf",
      });
      const sameNameSizeB = new File([new Uint8Array([5, 6, 7, 8])], "dup.pdf", {
        type: "application/pdf",
      });
      fireEvent.change(input, { target: { files: [sameNameSizeA, sameNameSizeB] } });

      await waitFor(() => expect(screen.getAllByText("dup.pdf")).toHaveLength(2));
      await waitFor(() => {
        expect(screen.getAllByText(/Ready for review/)).toHaveLength(2);
      });
    } finally {
      await test.destroy();
    }
  });

  it("recognizes identical bytes under different filenames as duplicate content", async () => {
    const test = await setupRepo();
    try {
      extractPdf.current.mockResolvedValue(pdfResult);
      parseStatementDoc.current.mockReturnValue(parsedDocument([section()]));

      render(<StatementImportScreen />);
      const input = screen.getByLabelText(/PDF statements/i);
      const bytes = new Uint8Array([9, 8, 7, 6]);
      const namedA = new File([bytes], "a.pdf", { type: "application/pdf" });
      const namedB = new File([bytes], "b.pdf", { type: "application/pdf" });
      fireEvent.change(input, { target: { files: [namedA, namedB] } });

      await waitFor(() => expect(screen.getByText("a.pdf")).toBeInTheDocument());
      await waitFor(() => {
        // Same bytes → one session only, regardless of filename.
        expect(screen.getAllByText("a.pdf")).toHaveLength(1);
        expect(screen.getAllByText(/Ready for review/)).toHaveLength(1);
      });
    } finally {
      await test.destroy();
    }
  });

  it("submits a ready local PDF to authenticated review without posting", async () => {
    const ownerId = "11111111-1111-4111-8111-111111111111";
    const test = await setupRepo(ownerId);
    try {
      extractPdf.current.mockResolvedValue(pdfResult);
      parseStatementDoc.current.mockReturnValue(parsedDocument([section()]));

      const captured: { body: FormData | null; owner: string | null } = {
        body: null,
        owner: null,
      };
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: string, init?: RequestInit) => {
          if (input === "/api/financial-imports/statements/source") {
            captured.body = init?.body as FormData;
            const headerMap = init?.headers as unknown as Record<string, string>;
            captured.owner = headerMap["X-Panam-Workspace-Owner"] ?? null;
            return Response.json({ id: "stmt-1", duplicate: false, filename: "stmt.pdf" });
          }
          return Response.json({});
        }),
      );

      render(<StatementImportScreen session={{ ownerId, guest: false }} />);
      const input = screen.getByLabelText(/PDF statements/i);
      const file = new File(["stmt"], "stmt.pdf", { type: "application/pdf" });
      fireEvent.change(input, { target: { files: [file] } });

      await waitFor(() => expect(screen.getByText(/Ready for review/)).toBeInTheDocument());

      const submitButton = screen.getByRole("button", {
        name: /Submit to authenticated review/,
      });
      fireEvent.click(submitButton);

      await waitFor(() => expect(captured.body).not.toBeNull());
      expect(captured.owner).toBe(ownerId);
      expect([...(captured.body as FormData | null)?.keys() ?? []]).toEqual(["file"]);
      expect(await test.db.transactions.count()).toBe(0);
      const submittedFile =
        captured.body === null ? null : (captured.body.get("file") as File | null);
      expect(submittedFile).toBeInstanceOf(File);
      expect(submittedFile?.name).toBe("stmt.pdf");
      expect(submittedFile?.type).toBe("application/pdf");
      await waitFor(() =>
        expect(screen.getByText(/Submitted to authenticated review/)).toBeInTheDocument(),
      );
    } finally {
      await test.destroy();
      vi.unstubAllGlobals();
    }
  });

  it("does not offer authenticated submission when not signed in", async () => {
    const test = await setupRepo();
    try {
      extractPdf.current.mockResolvedValue(pdfResult);
      parseStatementDoc.current.mockReturnValue(parsedDocument([section()]));

      render(<StatementImportScreen />);
      const input = screen.getByLabelText(/PDF statements/i);
      const file = new File(["stmt"], "stmt.pdf", { type: "application/pdf" });
      fireEvent.change(input, { target: { files: [file] } });

      await waitFor(() => expect(screen.getByText(/Ready for review/)).toBeInTheDocument());
      expect(
        screen.queryByRole("button", { name: /Submit to authenticated review/ }),
      ).toBeNull();
    } finally {
      await test.destroy();
    }
  });

  it("replaces the submit button with a done state (no double-submit via UI); server SHA-256 dedup handles re-upload", async () => {
    const ownerId = "11111111-1111-4111-8111-111111111111";
    const test = await setupRepo(ownerId);
    try {
      extractPdf.current.mockResolvedValue(pdfResult);
      parseStatementDoc.current.mockReturnValue(parsedDocument([section()]));

      let submissions = 0;
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: string) => {
          if (input === "/api/financial-imports/statements/source") {
            submissions += 1;
            return Response.json({ id: "stmt-1", duplicate: false, filename: "stmt.pdf" });
          }
          return Response.json({});
        }),
      );

      render(<StatementImportScreen session={{ ownerId, guest: false }} />);
      const input = screen.getByLabelText(/PDF statements/i);
      const file = new File(["stmt"], "stmt.pdf", { type: "application/pdf" });
      fireEvent.change(input, { target: { files: [file] } });

      await waitFor(() => expect(screen.getByText(/Ready for review/)).toBeInTheDocument());

      const submitButton = screen.getByRole("button", {
        name: /Submit to authenticated review/,
      });
      fireEvent.click(submitButton);

      await waitFor(() => expect(submissions).toBe(1));
      await waitFor(() =>
        expect(screen.getByText(/Submitted to authenticated review/)).toBeInTheDocument(),
      );

      // After submission the submit button is replaced by the done state: no
      // double-submit through the UI. Server-side SHA-256 dedup (existing
      // statement_imports source endpoint) returns the existing review on any
      // re-upload of identical bytes.
      expect(
        screen.queryByRole("button", { name: /Submit to authenticated review/ }),
      ).toBeNull();
      expect(submissions).toBe(1);
    } finally {
      await test.destroy();
      vi.unstubAllGlobals();
    }
  });
});
