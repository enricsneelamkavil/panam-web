import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { StatementReviews } from "./statement-reviews";
import type { FinancialImportsClient } from "./financial-imports";
import { statementSchema, statementSourceSubmittedEvent, type Statement } from "@/lib/statement-review";
import { cloudDatabaseName, parkedPrefix, queuePrefix } from "@/data/repositories/sync-outbox";

import { createTestDatabase, withTestDatabase } from "@/data/testing/harness";
import { createRepoContext, type RepoContext } from "@/data/repositories/run";
import { accountsRepository } from "@/data/repositories/accounts";
import { accountMappingsRepository } from "@/data/repositories/account-mappings";

const repoContext = vi.hoisted(() => ({ current: null as RepoContext | null }));
vi.mock("@/state/use-repo-context", () => ({ useRepoContext: () => repoContext.current }));

const STATEMENT_ID = "11111111-1111-4111-8111-111111111111";
const LINE_ID = "22222222-2222-4222-8222-222222222222";
const ACCOUNT_ID = "33333333-3333-4333-8333-333333333333";
const CATEGORY_ID = "44444444-4444-4444-8444-444444444444";

it("retains signed statement values and unrecognized metadata extensions", () => {
  const metadata = {
    openingBalance: -12345,
    closingBalance: -567,
    parserExtension: { entries: [1, 2] },
  };
  expect(statementSchema.parse(syntheticStatement({ metadata })).metadata).toEqual(metadata);
});

function baseFacts() {
  return {
    institution: "HDFC Bank",
    accountLastFour: "1234",
    statementDate: "2026-02-01",
    periodStart: "2026-01-01",
    periodEnd: "2026-01-31",
    openingBalance: 100000,
    closingBalance: 90000,
    totalDue: 90000,
    minimumDue: 5000,
    dueDate: "2026-02-15",
    creditLimit: null,
    availableCredit: null,
    rewardPoints: null,
    emiSummary: null,
    currency: "INR",
  };
}

function syntheticStatement(overrides: Partial<Statement> = {}): Statement {
  return {
    id: STATEMENT_ID,
    revision: STATEMENT_ID,
    sourceName: "synthetic-statement.pdf",
    sha256: "a".repeat(64),
    metadata: { ...baseFacts(), fieldProvenance: {} },
    sourceDeletedAt: null,
    createdAt: "2026-02-01T00:00:00.000Z",
    lines: [],
    ...overrides,
  };
}

function makeClient(
  opts: {
    statements?: Statement[];
    reviewsAccounts?: unknown[];
    savedPasswords?: unknown[];
    onPost?: (path: string, body: unknown) => void;
    postResult?: (path: string, body: unknown) => unknown;
    failStatements?: boolean;
  } = {},
): FinancialImportsClient {
  const json = vi.fn(async (_schema: unknown, path: string, body?: unknown) => {
    if (path.startsWith("/reviews")) {
      return {
        reviews: [],
        accounts: opts.reviewsAccounts ?? [
          {
            id: ACCOUNT_ID,
            name: "Synthetic Bank",
            type: "bank",
            lastFourDigits: "1234",
            methods: ["netBanking", "upi", "other"],
          },
        ],
        categories: [{ id: CATEGORY_ID, name: "Groceries" }],
        more: false,
      };
    }
    if (path === "/statements/passwords") {
      return { credentials: opts.savedPasswords ?? [] };
    }
    if (path.startsWith("/statements")) {
      if (body) {
        opts.onPost?.(path, body);
        return opts.postResult?.(path, body) ?? {};
      }
      if (opts.failStatements) throw new Error("offline");
      return { statements: [...(opts.statements ?? [])] };
    }
    return {};
  });
  return {
    json,
    request: vi.fn(async () => new Response(JSON.stringify({}), { status: 200 })),
  } as unknown as FinancialImportsClient;
}

async function useOwnerCache(ownerId = "owner-1") {
  const { db } = await createTestDatabase({ name: cloudDatabaseName(ownerId) });
  repoContext.current = createRepoContext(db);
  return db;
}

afterEach(async () => {
  const db = repoContext.current?.db;
  repoContext.current = null;
  if (db?.name.startsWith("panam-cloud-")) await db.delete();
  vi.clearAllMocks();
});

function statementLines(imported: number, ignored: number, pending: number): Statement["lines"] {
  return Array.from({ length: imported + ignored + pending }, (_, index) => ({
    id: `55555555-5555-4555-8555-${String(index).padStart(12, "0")}`,
    statementId: STATEMENT_ID,
    fingerprint: "fp",
    extracted: { amountMinor: 500, isCredit: false, localDate: "2026-01-05", description: "Cafe" },
    confirmed: null,
    decision: index < imported ? "imported" : index < imported + ignored ? "ignored" : null,
    transactionId: index < imported ? "ledger-entry" : null,
  }));
}

async function statementHeader() {
  const title = await screen.findByRole("heading", { name: "synthetic-statement.pdf" });
  return within(title.closest("li")!.firstElementChild as HTMLElement);
}

describe("Statement review status", () => {
  it.each([
    [0, 5, 0, "Ignored"],
    [5, 0, 0, "Approved"],
    [3, 2, 0, "Review complete"],
    [3, 1, 1, "Partially reviewed"],
    [0, 2, 3, "Partially reviewed"],
    [0, 0, 5, "Needs review"],
    [0, 0, 0, "Incomplete extraction"],
  ])(
    "shows %i approved, %i ignored and %i pending as %s",
    async (imported, ignored, pending, label) => {
      const statement = syntheticStatement({ lines: statementLines(imported, ignored, pending) });
      render(
        <StatementReviews client={makeClient({ statements: [statement] })} ownerId="owner-1" />,
      );
      expect((await statementHeader()).getByText(label, { exact: true })).toBeVisible();
    },
  );

  it("keeps a completed review visible after a fresh read requires a password", async () => {
    const statement = syntheticStatement({ lines: statementLines(0, 5, 0) });
    const api = makeClient({
      statements: [statement],
      postResult: () => ({ status: "password-required" }),
    });
    render(<StatementReviews client={api} ownerId="owner-1" />);
    const header = await statementHeader();
    expect(header.getByText("Ignored", { exact: true })).toBeVisible();
    expect(screen.queryByLabelText("PDF password")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Re-read source" }));
    expect(await screen.findByLabelText("PDF password")).toBeVisible();
    expect(header.getByText("Ignored", { exact: true })).toBeVisible();
    expect(header.queryByText("Password required", { exact: true })).toBeNull();
  });

  it("shows a persisted linked row as resolved and retains it after source removal", async () => {
    const lines = statementLines(1, 0, 0).map((line) => ({ ...line, linkedExisting: true }));
    const statement = syntheticStatement({ lines });
    const removed = syntheticStatement({ lines, sourceDeletedAt: "2026-02-02T00:00:00Z" });
    const { rerender } = render(
      <StatementReviews client={makeClient({ statements: [statement] })} ownerId="owner-1" />,
    );
    expect((await statementHeader()).getByText("Approved", { exact: true })).toBeVisible();
    expect(
      await screen.findByText("Linked to existing transaction", { exact: true }),
    ).toBeVisible();
    expect(screen.queryByText(/1 approved/)).toBeNull();
    rerender(<StatementReviews client={makeClient({ statements: [removed] })} ownerId="owner-1" />);
    await waitFor(async () =>
      expect((await statementHeader()).getByText("Source removed", { exact: true })).toBeVisible(),
    );
    expect(screen.getByText("Linked to existing transaction", { exact: true })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Re-read source" })).toBeNull();
  });

  it("restores an approved source only through an explicit PDF upload to its existing review", async () => {
    const statement = syntheticStatement({
      sourceDeletedAt: "2026-02-02T00:00:00Z",
      lines: statementLines(1, 0, 0),
    });
    const client = makeClient({ statements: [statement] });
    render(<StatementReviews client={client} ownerId="owner-1" />);
    const input = await screen.findByLabelText("Restore original PDF");
    expect(client.request).not.toHaveBeenCalled();
    const file = new File(["%PDF-1.4 test"], "original.pdf", { type: "application/pdf" });
    fireEvent.change(input, { target: { files: [file] } });
    await waitFor(() => expect(client.request).toHaveBeenCalledTimes(1));
    const [endpoint, form] = vi.mocked(client.request).mock.calls[0]!;
    expect(endpoint).toBe("/statements/source");
    expect(form).toBeInstanceOf(FormData);
    expect((form as FormData).get("restoreId")).toBe(statement.id);
    expect((form as FormData).get("file")).toBe(file);
  });
});

describe("StatementReviews", () => {
  it.each([
    { action: "Link to this transaction", target: "existing-transaction" },
    { action: "Record as separate transaction", target: undefined },
  ])("requires an explicit statement duplicate decision: $action", async ({ action, target }) => {
    const extracted = {
      amountMinor: 500,
      isCredit: false,
      localDate: "2026-01-05",
      description: "Synthetic cafe",
    };
    const statement = syntheticStatement({
      lines: [
        {
          id: LINE_ID,
          statementId: STATEMENT_ID,
          fingerprint: "fp",
          extracted,
          confirmed: {
            ...extracted,
            type: "expense",
            accountId: ACCOUNT_ID,
            categoryId: CATEGORY_ID,
            paymentMethod: null,
          },
          decision: null,
          transactionId: null,
        },
      ],
    });
    const duplicateToken = "a".repeat(64);
    const posts = vi.fn();
    const client = makeClient({
      statements: [statement],
      onPost: posts,
      postResult: (_path, body) =>
        (body as { operation?: string }).operation === "matches"
          ? {
              duplicateToken,
              matches: [
                {
                  id: "existing-transaction",
                  amountMinor: 500,
                  localDate: "2026-01-05",
                  name: "Ledger cafe",
                  linkable: true,
                },
              ],
            }
          : {
              outcomes: [
                {
                  id: LINE_ID,
                  status: "imported",
                  transactionId: "existing-transaction",
                  linkedExisting: Boolean(target),
                },
              ],
            },
    });
    const db = await useOwnerCache();
    render(<StatementReviews client={client} ownerId="owner-1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Approve" }));
    const choose = await screen.findByRole("button", { name: action });
    expect(posts.mock.calls).toEqual([
      [
        "/statements/decide",
        { operation: "matches", id: STATEMENT_ID, revision: statement.revision, lineId: LINE_ID },
      ],
    ]);
    const pending = { key: queuePrefix + "1", value: { version: 1, changes: [] } };
    await db.meta.put(pending);
    fireEvent.click(choose);
    expect(await screen.findByText(/pending ledger changes/)).toBeVisible();
    expect(posts).toHaveBeenCalledTimes(1);
    await db.meta.delete(pending.key);
    await db.meta.put({ ...pending, key: parkedPrefix + "1" });
    fireEvent.click(choose);
    expect(posts).toHaveBeenCalledTimes(1);
    await db.meta.delete(parkedPrefix + "1");
    fireEvent.click(choose);
    await waitFor(() =>
      expect(posts).toHaveBeenLastCalledWith("/statements/decide", {
        operation: "approve",
        id: STATEMENT_ID,
        revision: statement.revision,
        selected: [LINE_ID],
        duplicateDecisions: {
          [LINE_ID]: { duplicateToken, ...(target ? { linkTransactionId: target } : {}) },
        },
      }),
    );
    expect(
      await screen.findByText(
        target ? "Source row linked to an existing transaction." : "Statement row approved.",
      ),
    ).toBeVisible();
  });
  it("shows a loading state then an empty state", async () => {
    const client = makeClient({ statements: [] });
    render(<StatementReviews client={client} ownerId="owner-1" />);
    expect(screen.getByText(/loading statements/i)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText(/no statements yet/i)).toBeInTheDocument());
  });

  it("shows an actionable error when statements cannot load", async () => {
    const client = makeClient({ failStatements: true });
    render(<StatementReviews client={client} ownerId="owner-1" />);
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(/could not load statements/i),
    );
  });

  it("renders a statement card with status, institution, account id, period and unknowns", async () => {
    const statement = syntheticStatement({
      metadata: {
        ...baseFacts(),
        accountLastFour: null,
        periodStart: null,
        periodEnd: null,
        creditLimit: null,
        emiSummary: null,
        fieldProvenance: {},
      },
    });
    render(<StatementReviews client={makeClient({ statements: [statement] })} ownerId="owner-1" />);
    await waitFor(() => expect(screen.getByText("synthetic-statement.pdf")).toBeInTheDocument());
    expect(screen.getAllByText(/hdfc bank/i).length).toBeGreaterThan(0);
    // account identifier unknown
    expect(screen.getAllByText(/account identifier/i).length).toBeGreaterThan(0);
    // unknown period
    const periodText = screen.getAllByText(/unknown/i);
    expect(periodText.length).toBeGreaterThan(0);
    // processing status badge
    expect(screen.getByText(/incomplete extraction/i)).toBeInTheDocument();
  });

  it("surfaces incomplete extraction when no lines were found", async () => {
    const statement = syntheticStatement({
      metadata: { ...baseFacts(), fieldProvenance: {} },
      lines: [],
    });
    render(<StatementReviews client={makeClient({ statements: [statement] })} ownerId="owner-1" />);
    await waitFor(() =>
      expect(screen.getByText(/no transaction lines were extracted/i)).toBeInTheDocument(),
    );
  });

  it("shows saved password controls as optional and never displays a password", async () => {
    render(
      <StatementReviews
        client={makeClient({ statements: [syntheticStatement()] })}
        ownerId="owner-1"
      />,
    );
    await waitFor(() => expect(screen.getByText("synthetic-statement.pdf")).toBeInTheDocument());
    // Saved passwords section exists; no password value rendered
    expect(screen.getAllByText(/saved passwords/i).length).toBeGreaterThan(0);
    expect(screen.queryByDisplayValue(/secret/i)).toBeNull();
  });

  it("confirms source deletion preserves approved ledger transactions", async () => {
    const posts: { path: string; body: unknown }[] = [];
    const client = makeClient({
      statements: [syntheticStatement()],
      onPost: (path, body) => posts.push({ path, body }),
    });
    render(<StatementReviews client={client} ownerId="owner-1" />);
    await waitFor(() => expect(screen.getByText("synthetic-statement.pdf")).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: /remove source/i }));
    const dialog = await screen.findByRole("alertdialog", { name: /confirm source removal/i });
    expect(
      within(dialog).getByText(
        /approved ledger transactions, review decisions, source fingerprints and links remain/i,
      ),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByText(/saved passwords stay until separately deleted/i),
    ).toBeInTheDocument();
    expect(within(dialog).getByText(/removes the PDF and verbatim excerpts/i)).toBeVisible();
    fireEvent.click(
      within(dialog).getByRole("button", { name: /remove source, keep ledger transactions/i }),
    );
    await waitFor(() =>
      expect(
        posts.some((p) => (p.body as { operation?: string }).operation === "delete-source"),
      ).toBe(true),
    );
  });

  it("blocks saving incomplete lines and does not fabricate values", async () => {
    const statement = syntheticStatement({
      lines: [
        {
          id: LINE_ID,
          statementId: STATEMENT_ID,
          fingerprint: "fp",
          extracted: {
            amountMinor: 500,
            isCredit: false,
            localDate: "2026-01-05",
            description: "Synthetic cafe",
          },
          confirmed: null,
          transactionId: null,
          decision: null,
        },
      ],
    });
    render(<StatementReviews client={makeClient({ statements: [statement] })} ownerId="owner-1" />);
    await waitFor(() => expect(screen.getByDisplayValue("Synthetic cafe")).toBeInTheDocument());
    // no category selected -> cannot save for approval
    expect(screen.getByText(/complete amount, date, account and category/i)).toBeInTheDocument();
  });

  it("surfaces per-line approval failures from the backend", async () => {
    const statement = syntheticStatement({
      lines: [
        {
          id: LINE_ID,
          statementId: STATEMENT_ID,
          fingerprint: "fp",
          extracted: {
            amountMinor: 500,
            isCredit: false,
            localDate: "2026-01-05",
            description: "Synthetic cafe",
          },
          confirmed: {
            amountMinor: 500,
            isCredit: false,
            localDate: "2026-01-05",
            description: "Synthetic cafe",
            type: "expense",
            accountId: ACCOUNT_ID,
            categoryId: CATEGORY_ID,
            paymentMethod: null,
          },
          transactionId: null,
          decision: null,
        },
      ],
    });
    const client = makeClient({
      statements: [statement],
      postResult: (path, body) => {
        if ((body as { operation?: string }).operation === "approve") {
          return {
            outcomes: [
              {
                id: LINE_ID,
                status: "failed",
                message:
                  "A possible matching ledger transaction exists. Review it before importing.",
              },
            ],
          };
        }
        return {};
      },
    });
    await useOwnerCache();
    render(<StatementReviews client={client} ownerId="owner-1" />);
    await waitFor(() => expect(screen.getByDisplayValue("Synthetic cafe")).toBeInTheDocument());
    const approveButtons = screen.getAllByRole("button", { name: /^approve$/i });
    fireEvent.click(approveButtons[0]!);
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(/possible matching ledger transaction/i),
    );
  });
});

describe("StatementReviews saved passwords", () => {
  it("retrieves authoritative server-backed saved credentials after a fresh session", async () => {
    const client = makeClient({
      statements: [],
      savedPasswords: [
        {
          id: "55555555-5555-4555-8555-555555555555",
          institutionKey: "hdfcbank",
          accountId: ACCOUNT_ID,
          accountName: "Synthetic Bank",
          ruleId: null,
          ruleSender: null,
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-02T00:00:00.000Z",
        },
      ],
    });
    render(<StatementReviews client={client} ownerId="owner-1" />);
    // authoritative list retrieved from server (not session-known)
    await waitFor(() => expect(screen.getByText(/institution hdfcbank/i)).toBeInTheDocument());
    expect(screen.getAllByText(/synthetic bank/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/account/i).length).toBeGreaterThan(0);
    // no sensitive material rendered
    expect(screen.queryByDisplayValue(/secret/i)).toBeNull();
    expect(document.body.textContent?.toLowerCase()).not.toMatch(
      /ciphertext|nonce|key_id|unlocktoken/,
    );
  });

  it("shows loading then empty saved-passwords state", async () => {
    render(
      <StatementReviews
        client={makeClient({ statements: [], savedPasswords: [] })}
        ownerId="owner-1"
      />,
    );
    await waitFor(() => expect(screen.getByText(/no saved passwords/i)).toBeInTheDocument());
  });
});

it("routes a staged protected PDF through section review and reloads durable partial approval", async () => {
  const otherAccount = "66666666-6666-4666-8666-666666666666";
  const sectionRows = statementLines(0, 0, 3).map((row, index) => ({
    ...row,
    sectionId: index < 2 ? `section-${index + 1}` : null,
    extracted: { ...row.extracted, description: ["Cafe A", "Cafe B", "Unresolved charge"][index]! },
  }));
  const sections = [1, 2].map((number) => ({
    sectionId: `section-${number}`,
    lineRange: { start: number, end: number + 1 },
    revision: STATEMENT_ID,
    institution: "HDFC Bank",
    instrument: "bank" as const,
    accountLastFour: "1234",
    periodStart: "2026-01-01",
    periodEnd: "2026-01-31",
    openingBalance: 1000,
    closingBalance: 500,
    warnings: [],
    state: "pending" as const,
    targetAccountId: null,
    failure: null,
  }));
  const staged: Statement[] = [];
  const posts: Record<string, unknown>[] = [];
  const client = makeClient({
    statements: staged,
    reviewsAccounts: [
      { id: ACCOUNT_ID, name: "Bank A", type: "bank", lastFourDigits: "1234", methods: ["upi"] },
      { id: otherAccount, name: "Bank B", type: "bank", lastFourDigits: "1234", methods: ["upi"] },
    ],
    postResult: (path, body) => {
      const input = body as Record<string, unknown>;
      posts.push(input);
      if (path.endsWith("/unlock")) {
        if (!input.password) return { status: "password-required" };
        staged[0] = syntheticStatement({
          metadata: {},
          lines: sectionRows,
          sectionReview: { mode: "sections", sections, warnings: [] },
        });
        return {
          status: "unlocked",
          text: "ignored client text",
          sectioned: true,
          pageCount: 1,
          rememberedPasswordId: null,
          canRemember: true,
        };
      }
      if (input.operation === "section-save") {
        const current = staged[0]!;
        staged[0] = {
          ...current,
          lines: current.lines.map((row) =>
            row.sectionId === "section-1"
              ? {
                  ...row,
                  confirmed: {
                    ...row.extracted,
                    type: "expense",
                    accountId: otherAccount,
                    categoryId: CATEGORY_ID,
                    paymentMethod: null,
                  },
                }
              : row,
          ),
          sectionReview: {
            ...current.sectionReview!,
            sections: [
              { ...sections[0]!, revision: LINE_ID, targetAccountId: otherAccount },
              sections[1]!,
            ],
          },
        };
        return { saved: true, revision: LINE_ID };
      }
      if (input.operation === "section-approve") {
        const current = staged[0]!;
        staged[0] = {
          ...current,
          lines: current.lines.map((row) =>
            row.sectionId === "section-1"
              ? { ...row, decision: "imported", transactionId: "ledger-a" }
              : row,
          ),
          sectionReview: {
            ...current.sectionReview!,
            sections: [
              { ...current.sectionReview!.sections[0]!, state: "approved" },
              { ...sections[1]!, state: "failed", failure: "Review the category and retry." },
            ],
          },
        };
        return {
          outcomes: [{ id: sectionRows[0]!.id, status: "imported", transactionId: "ledger-a" }],
        };
      }
      return {};
    },
  });
  vi.mocked(client.request).mockImplementation(async (_endpoint, form) => {
    expect(form).toBeInstanceOf(FormData);
    expect((form as FormData).get("attachmentId")).toBe(LINE_ID);
    staged.push(syntheticStatement({ metadata: {}, lines: [] }));
    return new Response(JSON.stringify({ id: STATEMENT_ID }));
  });
  await useOwnerCache();
  const { unmount } = render(<StatementReviews client={client} ownerId="owner-1" />);
  window.dispatchEvent(
    new CustomEvent("panam:add-staged-statement", {
      detail: { messageId: STATEMENT_ID, attachmentId: LINE_ID },
    }),
  );
  fireEvent.click(await screen.findByRole("button", { name: "Re-read source" }));
  fireEvent.change(await screen.findByLabelText("PDF password"), { target: { value: "fixture" } });
  fireEvent.click(screen.getByRole("button", { name: "Unlock" }));

  const first = within(await screen.findByRole("region", { name: "Account section 1" }));
  const second = within(screen.getByRole("region", { name: "Account section 2" }));
  expect(first.getByLabelText("Target account")).toHaveTextContent("Select…");
  expect(second.getByLabelText("Target account")).toHaveTextContent("Select…");
  fireEvent.click(first.getByLabelText("Target account"));
  fireEvent.click(first.getByRole("button", { name: /Bank B/ }));
  fireEvent.click(first.getByLabelText("Category"));
  fireEvent.click(first.getByRole("button", { name: "Groceries" }));
  fireEvent.click(first.getByRole("button", { name: "Save section review" }));
  await waitFor(() =>
    expect(
      within(screen.getByRole("region", { name: "Account section 1" })).getByRole("button", {
        name: "Approve section",
      }),
    ).toBeEnabled(),
  );
  fireEvent.click(
    within(screen.getByRole("region", { name: "Account section 1" })).getByRole("button", {
      name: "Approve section",
    }),
  );
  expect(await screen.findByText("Partially reviewed", { exact: true })).toBeVisible();
  expect(
    posts.filter(
      ({ operation }) => operation === "section-save" || operation === "section-approve",
    ),
  ).toMatchObject([
    {
      operation: "section-save",
      sectionId: "section-1",
      targetAccountId: otherAccount,
      rows: [{ lineId: sectionRows[0]!.id, categoryId: CATEGORY_ID }],
    },
    {
      operation: "section-approve",
      sectionId: "section-1",
      targetAccountId: otherAccount,
      revision: LINE_ID,
      selected: [sectionRows[0]!.id],
    },
  ]);
  expect(posts.filter((input) => "password" in input)).toHaveLength(1);
  unmount();
  render(<StatementReviews client={client} ownerId="owner-1" />);
  expect(await screen.findByText("Partially reviewed", { exact: true })).toBeVisible();
  expect(screen.getByText("Review the category and retry.")).toBeVisible();
  expect(screen.getByText("Unresolved rows without an account section")).toBeVisible();
  expect(screen.queryByLabelText("PDF password")).toBeNull();
});

it("offers independent remembered targets and treats a different section choice as temporary", async () => {
  await withTestDatabase(async (db) => {
    const ctx = createRepoContext(db);
    repoContext.current = ctx;
    const repo = accountsRepository(ctx);
    const bank = await repo.create({
      name: "Remembered Bank",
      type: "bank",
      balanceMinor: 0,
      lastFourDigits: "1234",
    });
    const temporary = await repo.create({
      name: "Temporary Bank",
      type: "bank",
      balanceMinor: 0,
      lastFourDigits: "9999",
    });
    const card = await repo.create({
      name: "Remembered Card",
      type: "creditCard",
      balanceMinor: 0,
      lastFourDigits: "1234",
    });
    const mappings = accountMappingsRepository(ctx);
    await mappings.confirm(
      { institution: "HDFC Bank", accountType: "bank", lastFourDigits: "1234" },
      bank.id,
      ctx.now(),
    );
    await mappings.confirm(
      { institution: "SBI Card", accountType: "creditCard", lastFourDigits: "1234" },
      card.id,
      ctx.now(),
    );
    const before = await mappings.list();
    const posts = vi.fn();
    const statement = syntheticStatement({
      sectionReview: {
        mode: "sections",
        warnings: [],
        sections: [
          { sectionId: "section-1", institution: "HDFC Bank", instrument: "bank" },
          { sectionId: "section-2", institution: "SBI Card", instrument: "creditCard" },
        ].map((item) => ({
          ...item,
          instrument: item.instrument as "bank" | "creditCard",
          lineRange: { start: 1, end: 2 },
          revision: STATEMENT_ID,
          accountLastFour: "1234",
          periodStart: null,
          periodEnd: null,
          openingBalance: null,
          closingBalance: null,
          warnings: [],
          state: "pending",
          targetAccountId: null,
          failure: null,
        })),
      },
      lines: statementLines(0, 0, 2).map((line, i) => ({ ...line, sectionId: `section-${i + 1}` })),
    });
    const { unmount } = render(
      <StatementReviews
        client={makeClient({
          statements: [statement],
          onPost: posts,
          reviewsAccounts: [bank, temporary, card].map((account) => ({ ...account, methods: [] })),
        })}
        ownerId="owner-1"
      />,
    );
    try {
      const first = within(await screen.findByRole("region", { name: "Account section 1" }));
      const second = within(screen.getByRole("region", { name: "Account section 2" }));
      expect(
        await first.findByRole("button", {
          name: "Use remembered account (Remembered Bank •••• 1234)",
        }),
      ).toBeVisible();
      fireEvent.click(
        await second.findByRole("button", {
          name: "Use remembered account (Remembered Card •••• 1234)",
        }),
      );
      expect(second.getByLabelText("Target account")).toHaveTextContent("Remembered Card");
      expect(first.getByLabelText("Target account")).toHaveTextContent("Select…");
      fireEvent.click(first.getByLabelText("Target account"));
      fireEvent.click(first.getByRole("button", { name: /Temporary Bank/ }));
      fireEvent.click(first.getByRole("button", { name: "Save section review" }));
      await waitFor(() =>
        expect(posts).toHaveBeenCalledWith(
          "/statements/decide",
          expect.objectContaining({
            operation: "section-save",
            sectionId: "section-1",
            targetAccountId: temporary.id,
          }),
        ),
      );
      expect(await mappings.list()).toEqual(before);
    } finally {
      unmount();
    }
  });
});

it("refreshes the submitted source only in the owning statement review", async () => {
  const rows: Statement[] = [];
  const client = makeClient({ statements: rows });
  render(<StatementReviews client={client} ownerId="owner-1" />);
  await waitFor(() => expect(client.json).toHaveBeenCalledWith(expect.anything(), "/statements?offset=0"));
  rows.push(syntheticStatement());
  window.dispatchEvent(new CustomEvent(statementSourceSubmittedEvent, { detail: "other-owner" }));
  expect(screen.queryByText("synthetic-statement.pdf")).toBeNull();
  window.dispatchEvent(new CustomEvent(statementSourceSubmittedEvent, { detail: "owner-1" }));
  expect(await screen.findByText("synthetic-statement.pdf")).toBeVisible();
});
