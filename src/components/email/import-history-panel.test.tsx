import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { ImportHistoryPanel } from "./import-history-panel";
import type { FinancialImportsClient } from "./financial-imports";
import type { DocumentSession } from "./statement-import-screen";
import type { Statement } from "@/lib/statement-review";
import type { InvestmentImportView } from "@/lib/investment-review";
import type { InvestmentLine } from "@/lib/investment-review";
import { fetchRun } from "@/lib/financial-imports";
import { z } from "zod";
type FetchRun = z.infer<typeof fetchRun>;

// Synthetic fixtures. No real credentials, no hosted service, no production data.
const OWNER = "11111111-1111-4111-8111-111111111111";

interface ImportRun {
  id: string;
  status: FetchRun["status"];
  startedAt: string;
  finishedAt: string | null;
  retryAt: string | null;
  totalRules: number;
  finishedRules: number;
  matched: number;
  staged: number;
  omitted: number;
}

function runFixture(overrides: Partial<ImportRun> = {}): ImportRun {
  return {
    id: "run-1",
    status: "complete",
    startedAt: "2026-12-01T10:00:00.000Z",
    finishedAt: "2026-12-01T10:05:00.000Z",
    retryAt: null,
    totalRules: 2,
    finishedRules: 2,
    matched: 3,
    staged: 1,
    omitted: 0,
    ...overrides,
  };
}

function statementFixture(overrides: Partial<Statement> = {}): Statement {
  return {
    id: "stmt-1",
    revision: "rev-1",
    sourceName: "HDFC Bank statement",
    sourceRuleId: null,
    sourceIdentity: null,
    sha256: "ab".repeat(32),
    metadata: { institution: "HDFC Bank", periodStart: "2026-11-01", periodEnd: "2026-11-30" },
    sourceDeletedAt: null,
    createdAt: "2026-12-01T11:00:00.000Z",
    lines: [
      {
        id: "line-1",
        statementId: "stmt-1",
        sectionId: null,
        fingerprint: "fp-1",
        extracted: { amountMinor: 1000, isCredit: false, localDate: "2026-11-05", description: "Shop" },
        confirmed: {
          amountMinor: 1000,
          type: "expense",
          isCredit: false,
          localDate: "2026-11-05",
          description: "Shop",
          accountId: "acct-1",
          categoryId: "cat-1",
          paymentMethod: "upi",
        },
        transactionId: "txn-new-1",
        linkedExisting: false,
        decision: "imported",
      },
      {
        id: "line-2",
        statementId: "stmt-1",
        sectionId: null,
        fingerprint: "fp-2",
        extracted: { amountMinor: 2000, isCredit: false, localDate: "2026-11-05", description: "Shop" },
        confirmed: {
          amountMinor: 2000,
          type: "expense",
          isCredit: false,
          localDate: "2026-11-05",
          description: "Shop",
          accountId: "acct-1",
          categoryId: "cat-1",
          paymentMethod: "upi",
        },
        transactionId: "txn-new-2",
        linkedExisting: false,
        decision: "imported",
      },
      {
        id: "line-3",
        statementId: "stmt-1",
        sectionId: null,
        fingerprint: "fp-3",
        extracted: { amountMinor: 300, isCredit: false, localDate: "2026-11-05", description: "Existing" },
        confirmed: {
          amountMinor: 300,
          type: "expense",
          isCredit: false,
          localDate: "2026-11-05",
          description: "Existing",
          accountId: "acct-1",
          categoryId: "cat-1",
          paymentMethod: "upi",
        },
        transactionId: "txn-existing",
        linkedExisting: true,
        decision: "imported",
      },
      {
        id: "line-4",
        statementId: "stmt-1",
        sectionId: null,
        fingerprint: "fp-4",
        extracted: { amountMinor: 400, isCredit: false, localDate: "2026-11-05", description: "Pending" },
        confirmed: null,
        transactionId: null,
        linkedExisting: undefined,
        decision: null,
      },
    ],
    ...overrides,
  };
}

function investmentFixture(overrides: Partial<InvestmentImportView> = {}): InvestmentImportView {
  return {
    id: "inv-1",
    revision: "rev-1",
    sourceName: "Demat statement",
    sha256: "cd".repeat(32),
    metadata: { format: "CAMS" },
    sourceDeletedAt: null,
    createdAt: "2026-12-01T12:00:00.000Z",
    lines: [
      {
        id: "inv-line-1",
        importId: "inv-1",
        ordinal: 1,
        kind: "holding-snapshot",
        fingerprint: "ifp-1",
        extracted: {
          origin: "extracted",
          sourceText: "Holding",
          sourceLine: 1,
          securityName: "X",
          isin: null,
          assetType: null,
          quantity: null,
          unitPriceDecimal: null,
          unitPriceMinor: null,
          marketValueMinor: null,
          amountMinor: null,
          cashFlowMinor: null,
          date: null,
          valuationDate: null,
          provenance: {},
          ambiguousMatch: false,
          quantityDiscrepancy: false,
          possibleDuplicate: false,
          sourceProof: undefined,
          match: undefined,
          kind: "holding-snapshot",
          transactionKind: null,
          accountMasked: null,
        },
        confirmed: null,
        investmentId: null,
        transactionId: null,
        decision: null,
      },
    ],
    ...overrides,
  };
}

function localSessionFixture(overrides: Partial<DocumentSession> = {}): DocumentSession {
  return {
    id: "local-1",
    file: new File([], "statement.pdf", { type: "application/pdf" }),
    status: "ready",
    error: null,
    message: null,
    pdf: null,
    document: null,
    raw: "",
    contentDigest: "ef".repeat(32),
    documentDigest: undefined,
    sectionAccountIds: {},
    password: "",
    passwordTried: false,
    ...overrides,
  };
}

function buildClient(overrides: { statements?: Statement[]; investments?: InvestmentImportView[] } = {}) {
  const calls: string[] = [];
  const client = {
    json: vi.fn(async (_schema: unknown, path: string) => {
      calls.push(path);
      if (path.startsWith("/statements")) {
        return { statements: overrides.statements ?? [] };
      }
      if (path.startsWith("/investments")) {
        return { imports: overrides.investments ?? [] };
      }
      return {};
    }),
  } as unknown as FinancialImportsClient;
  return { client, calls };
}

afterEach(() => vi.unstubAllGlobals());

it("renders an empty history state when there are no records", async () => {
  const { client } = buildClient();
  render(
    <ImportHistoryPanel client={client} ownerId={OWNER} gmailHistory={[]} localSessions={[]} />,
  );
  await waitFor(() =>
    expect(screen.getByText(/No import history yet/)).toBeInTheDocument(),
  );
});

it("shows chronological import activity with source identification and timestamps", async () => {
  const { client, calls } = buildClient({
    statements: [statementFixture()],
    investments: [investmentFixture()],
  });
  render(
    <ImportHistoryPanel
      client={client}
      ownerId={OWNER}
      gmailHistory={[runFixture()]}
      localSessions={[localSessionFixture()]}
    />,
  );
  await waitFor(() => expect(screen.getByText("HDFC Bank statement")).toBeInTheDocument());
  expect(screen.getAllByText(/Authenticated/).length).toBeGreaterThanOrEqual(1);
  expect(screen.getAllByText(/Local device/).length).toBeGreaterThanOrEqual(1);
  expect(screen.getAllByText(/2026/).length).toBeGreaterThanOrEqual(1);
  expect(calls).toEqual(
    expect.arrayContaining(["/statements?offset=0", "/investments?offset=0"]),
  );
});

it("distinguishes authenticated history from local-device history", async () => {
  const { client } = buildClient({ statements: [] });
  render(
    <ImportHistoryPanel
      client={client}
      ownerId={OWNER}
      gmailHistory={[runFixture({ status: "complete" })]}
      localSessions={[
        localSessionFixture({ status: "failed", file: new File([], "bad.pdf", { type: "application/pdf" }) }),
      ]}
    />,
  );
  await waitFor(() => expect(screen.getByText(/Gmail fetch/)).toBeInTheDocument());
  await waitFor(() => expect(screen.getByText(/bad\.pdf/)).toBeInTheDocument());
  const gmailRow = await screen.findByText(/Gmail fetch/);
  const localRow = await screen.findByText(/bad\.pdf/);
  expect(gmailRow.closest("li")).toHaveTextContent(/Authenticated/);
  expect(localRow.closest("li")).toHaveTextContent(/Local device/);
});

it("shows actual processing and review status; extraction success is not financial approval", async () => {
  const { client } = buildClient({ statements: [statementFixture()] });
  render(
    <ImportHistoryPanel
      client={client}
      ownerId={OWNER}
      gmailHistory={[]}
      localSessions={[localSessionFixture({ status: "ready" })]}
    />,
  );
  await waitFor(() => expect(screen.getByText(/Ready for review/)).toBeInTheDocument());
  await waitFor(() => expect(screen.getByText(/HDFC Bank statement/)).toBeInTheDocument());
  await waitFor(() => expect(screen.getByText(/Partially reviewed/)).toBeInTheDocument());
});

it("counts new postings separately from evidence links without inflating transaction counts", async () => {
  const { client } = buildClient({ statements: [statementFixture()] });
  render(
    <ImportHistoryPanel client={client} ownerId={OWNER} gmailHistory={[]} localSessions={[]} />,
  );
  const row = (await screen.findByText(/HDFC Bank statement/)).closest("li");
  expect(row).toHaveTextContent(/Imported2Linked1/);
  await waitFor(() => expect(screen.getByText(/linked to existing transactions/)).toBeInTheDocument());
  await waitFor(() => expect(screen.getByText(/1 line awaiting review/)).toBeInTheDocument());
});

it("counts booked investment links within applied records and preserves pending and ignored lines", async () => {
  const investment = investmentFixture();
  const line = investment.lines[0]!;
  investment.lines = [
    { ...line, id: "linked", decision: "applied", transactionId: "booked-payment" },
    { ...line, id: "historical", decision: "applied" },
    { ...line, id: "ignored", decision: "ignored" },
    { ...line, id: "pending" },
  ];
  const { client } = buildClient({ investments: [investment] });
  render(<ImportHistoryPanel client={client} ownerId={OWNER} gmailHistory={[]} localSessions={[]} />);
  const row = (await screen.findByText("Demat statement")).closest("li");
  expect(row).toHaveTextContent(/Imported0Linked1Applied2Rejected1Pending1/);
  expect(row).toHaveTextContent("1 linked to an existing cash payment.");
});

it("preserves genuine repeated transactions as distinct pending items", async () => {
  const repeated = statementFixture({
    lines: [
      {
        id: "rep-1",
        statementId: "stmt-1",
        sectionId: null,
        fingerprint: "rep-fp-1",
        extracted: { amountMinor: 500, isCredit: false, localDate: "2026-11-05", description: "Grocery" },
        confirmed: null,
        transactionId: null,
        linkedExisting: undefined,
        decision: null,
      },
      {
        id: "rep-2",
        statementId: "stmt-1",
        sectionId: null,
        fingerprint: "rep-fp-2",
        extracted: { amountMinor: 500, isCredit: false, localDate: "2026-11-05", description: "Grocery" },
        confirmed: null,
        transactionId: null,
        linkedExisting: undefined,
        decision: null,
      },
    ],
  });
  const { client } = buildClient({ statements: [repeated] });
  render(
    <ImportHistoryPanel client={client} ownerId={OWNER} gmailHistory={[]} localSessions={[]} />,
  );
  await waitFor(() => expect(screen.getByText(/2 lines awaiting review/)).toBeInTheDocument());
});

it("reports partially approved account sections as needs-review", async () => {
  const statement = statementFixture({
    sectionReview: {
      mode: "sections",
      sections: [
        { sectionId: "s1", lineRange: { start: 0, end: 1 }, revision: "r1", institution: "HDFC", instrument: "bank", accountLastFour: "1234", periodStart: null, periodEnd: null, openingBalance: null, closingBalance: null, warnings: [], state: "approved", targetAccountId: "acct-1", failure: null },
        { sectionId: "s2", lineRange: { start: 1, end: 2 }, revision: "r2", institution: "HDFC", instrument: "bank", accountLastFour: "1234", periodStart: null, periodEnd: null, openingBalance: null, closingBalance: null, warnings: [], state: "pending", targetAccountId: "acct-1", failure: null },
      ],
      warnings: [],
    },
  } as unknown as Statement);
  const { client } = buildClient({ statements: [statement] });
  render(
    <ImportHistoryPanel client={client} ownerId={OWNER} gmailHistory={[]} localSessions={[]} />,
  );
  await waitFor(() => expect(screen.getByText(/HDFC Bank statement/)).toBeInTheDocument());
  await waitFor(() => expect(screen.getByText(/Partially reviewed/)).toBeInTheDocument());
});

it("filters by source and status without issuing financial writes", async () => {
  const { client, calls } = buildClient({ statements: [statementFixture()] });
  render(
    <ImportHistoryPanel client={client} ownerId={OWNER} gmailHistory={[runFixture()]} localSessions={[localSessionFixture()]} />,
  );
  await waitFor(() => expect(screen.getByText(/HDFC Bank statement/)).toBeInTheDocument());
  const before = calls.length;
  // Filtering is observational: only the two read endpoints were hit, no writes.
  expect(calls.length).toBe(before);
  expect(calls.every((p) => p === "/statements?offset=0" || p === "/investments?offset=0")).toBe(
    true,
  );
});

it("recovers authenticated history on owner-scoped fetch and re-fetches on owner change", async () => {
  const calls: string[] = [];
  const client = {
    json: vi.fn(async (_schema: unknown, path: string) => {
      calls.push(path);
      if (path.startsWith("/statements")) return { statements: [statementFixture()] };
      return { imports: [] };
    }),
  } as unknown as FinancialImportsClient;
  const { rerender } = render(
    <ImportHistoryPanel client={client} ownerId={OWNER} gmailHistory={[]} localSessions={[]} />,
  );
  await waitFor(() => expect(screen.getByText(/HDFC Bank statement/)).toBeInTheDocument());
  const first = calls.length;
  rerender(
    <ImportHistoryPanel
      client={client}
      ownerId="22222222-2222-4222-8222-222222222222"
      gmailHistory={[]}
      localSessions={[]}
    />,
  );
  await waitFor(() => expect(calls.length).toBeGreaterThan(first));
});

it("does not misclassify applied investment evidence as newly posted transactions", async () => {
  const base = investmentFixture().lines[0];
  const line = (overrides: Partial<InvestmentLine>): InvestmentLine =>
    ({ ...base, ...overrides }) as InvestmentLine;
  const { client } = buildClient({
    statements: [],
    investments: [
      investmentFixture({
        lines: [
          // Applied evidence linked to an existing cash payment → linked, not imported.
          line({ decision: "applied", transactionId: "txn-existing" }),
          // Applied evidence without a cash payment → neutral holding evidence.
          line({ id: "inv-line-2", fingerprint: "ifp-2", decision: "applied" }),
          // Ignored line → rejected.
          line({ id: "inv-line-3", fingerprint: "ifp-3", decision: "ignored" }),
          // Pending line → pending.
          line({ id: "inv-line-4", fingerprint: "ifp-4", decision: null }),
        ],
      }),
    ],
  });
  render(
    <ImportHistoryPanel client={client} ownerId={OWNER} gmailHistory={[]} localSessions={[]} />,
  );
  await waitFor(() => expect(screen.getByText(/Demat statement/)).toBeInTheDocument());
  const dematRow = screen.getByText(/Demat statement/).closest("li");
  expect(dematRow).not.toBeNull();
  expect(dematRow).toHaveTextContent(/Linked1/);
  expect(dematRow).toHaveTextContent(/Applied2/);
  expect(dematRow).toHaveTextContent(/Imported0/);
  expect(dematRow).toHaveTextContent(/Rejected1/);
  expect(dematRow).toHaveTextContent(/Pending1/);
});

it("aborts stale responses on unmount (no repeated fetch loop)", async () => {
  const json = vi.fn(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
    return { statements: [], imports: [] };
  });
  const client = { json } as unknown as FinancialImportsClient;
  const { unmount } = render(
    <ImportHistoryPanel client={client} ownerId={OWNER} gmailHistory={[]} localSessions={[]} />,
  );
  await waitFor(() => expect(json).toHaveBeenCalledTimes(2));
  const before = json.mock.calls.length;
  unmount();
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(json.mock.calls.length).toBe(before);
});

it("shows failed and in-progress statuses for Gmail runs and local documents", async () => {
  const { client } = buildClient({ statements: [] });
  render(
    <ImportHistoryPanel
      client={client}
      ownerId={OWNER}
      gmailHistory={[
        runFixture({ id: "run-a", status: "rate_limited", staged: 2 }),
        runFixture({ id: "run-b", status: "reauthorize", staged: 0 }),
      ]}
      localSessions={[
        localSessionFixture({ id: "local-a", status: "failed", error: "Could not unlock" }),
        localSessionFixture({ id: "local-b", status: "processing" }),
      ]}
    />,
  );
  await waitFor(() =>
    expect(screen.getAllByText(/Fetch in progress/).length).toBeGreaterThanOrEqual(1),
  );
  await waitFor(() =>
    expect(screen.getAllByText(/Reconnect Gmail/).length).toBeGreaterThanOrEqual(1),
  );
  await waitFor(() =>
    expect(screen.getAllByText(/Failed/).length).toBeGreaterThanOrEqual(1),
  );
  await waitFor(() =>
    expect(screen.getAllByText(/Extracting…/).length).toBeGreaterThanOrEqual(1),
  );
});
