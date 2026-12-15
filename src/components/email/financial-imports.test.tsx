import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { FinancialImports, type FinancialImportsClient } from "./financial-imports";
import { TransactionEmailReviews } from "./transaction-email-reviews";
import { type EmailReview } from "@/lib/transaction-email-review";

const OWNER = "11111111-1111-4111-8111-111111111111";
const SOURCE = "22222222-2222-4222-8222-222222222222";
const ATTACHMENT = "33333333-3333-4333-8333-333333333333";
const REVIEW = "44444444-4444-4444-8444-444444444444";
const ENDPOINT = "/api/financial-imports";
const date = "2026-12-01T12:00:00.000Z";

vi.mock("@/state/cloud-workspace", () => ({
  useCloudSession: () => ({ ownerId: OWNER, guest: false }),
}));
vi.mock("@/state/use-repo-context", () => ({ useRepoContext: () => null }));

afterEach(() => vi.unstubAllGlobals());

it("links a repeat alert only after selecting its existing ledger transaction", async () => {
  const transactionId = "existing-transaction";
  const duplicateToken = "a".repeat(64);
  const review: EmailReview = {
    id: SOURCE,
    version: REVIEW,
    sender: "sender@example.invalid",
    subject: "Repeat alert",
    receivedAt: date,
    sourceFormat: null,
    status: "duplicate",
    extraction: null,
    draft: {
      amountMinor: 1000,
      type: "expense",
      localDate: "2026-12-01",
      time: null,
      merchantName: "Shop",
      note: "",
      accountId: "bank",
      categoryId: "groceries",
      paymentMethod: null,
    },
    confirmed: true,
    problem: null,
    accountSuggestion: null,
    categorySuggestion: null,
    matches: [
      {
        id: transactionId,
        amountMinor: 1000,
        localDate: "2026-12-01",
        name: "Shop",
        imported: true,
        linkable: true,
      },
    ],
    duplicateToken,
    matchCount: 1,
    transactionId,
    canApprove: false,
  };
  const approve = vi.fn();
  let linked = false;
  const client = {
    json: vi.fn((_schema: unknown, _path: string, body?: unknown) => {
      if (!body)
        return Promise.resolve({
          reviews: [linked ? { ...review, status: "imported", linkedExisting: true } : review],
          accounts: [],
          categories: [],
          more: false,
        });
      approve(body);
      linked = true;
      return Promise.resolve({ outcomes: [{ id: SOURCE, status: "imported", transactionId }] });
    }),
  } as unknown as FinancialImportsClient;

  render(<TransactionEmailReviews client={client} lastFetch={undefined} ownerId={OWNER} />);
  const link = await screen.findByRole("button", { name: "Link to this transaction" });
  expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
  expect(approve).not.toHaveBeenCalled();
  fireEvent.click(link);
  await waitFor(() =>
    expect(approve).toHaveBeenCalledWith({
      operation: "approve",
      candidates: [
        { id: SOURCE, version: REVIEW, duplicateToken, linkTransactionId: transactionId },
      ],
    }),
  );
  expect(await screen.findByText(/Linked to existing transaction/)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Link to this transaction" })).toBeNull();
});

it.each([
  { kind: "statement", endpoint: "statements", label: "statement" },
  { kind: "demat", endpoint: "investments", label: "investment" },
])(
  "adds a staged $kind attachment through history and refreshes its review",
  async ({ kind, endpoint, label }) => {
    const name = "synthetic-source.pdf";
    const reviewName = "synthetic-review.pdf";
    let added = false;
    const upload = vi.fn((init?: RequestInit) => {
      const body = init?.body;
      if (!(body instanceof FormData))
        return Response.json({ error: "Expected multipart form data" }, { status: 400 });
      if (body.get("messageId") !== SOURCE || body.get("attachmentId") !== ATTACHMENT)
        return Response.json({ error: "Unexpected attachment" }, { status: 400 });
      added = true;
      return Response.json({ id: REVIEW });
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string, init?: RequestInit) => {
        if (input === ENDPOINT)
          return Response.json({
            email: "synthetic@example.invalid",
            connection: "connected",
            rules: [],
            targets: [],
            active: null,
            history: [
              {
                id: REVIEW,
                startedAt: date,
                finishedAt: date,
                retryAt: null,
                status: "complete",
                totalRules: 1,
                finishedRules: 1,
                matched: 1,
                staged: 1,
                omitted: 0,
              },
            ],
            moreHistory: false,
          });
        if (input.startsWith(ENDPOINT + "/sources/"))
          return Response.json({
            more: false,
            sources: [
              {
                id: SOURCE,
                sender: "sender@example.invalid",
                subject: "Synthetic staged source",
                receivedAt: date,
                status: "staged",
                contentOmitted: false,
                omittedAttachments: 0,
                associations: [{ ruleId: REVIEW, kind, targetId: null }],
                attachments: [{ id: ATTACHMENT, filename: name }],
              },
            ],
          });
        if (input.endsWith("/" + endpoint + "/source")) return upload(init);
        const review = {
          id: REVIEW,
          revision: REVIEW,
          sourceName: reviewName,
          sha256: "a".repeat(64),
          metadata: {},
          sourceDeletedAt: null,
          createdAt: date,
          lines: [],
        };
        if (input.startsWith(ENDPOINT + "/statements?"))
          return Response.json({ statements: endpoint === "statements" && added ? [review] : [] });
        if (input.startsWith(ENDPOINT + "/investments?"))
          return Response.json({ imports: endpoint === "investments" && added ? [review] : [] });
        if (input.endsWith("/passwords")) return Response.json({ credentials: [] });
        if (input.startsWith(ENDPOINT + "/reviews"))
          return Response.json({ reviews: [], accounts: [], categories: [], more: false });
        return Response.json({});
      }),
    );

    render(<FinancialImports />);
    fireEvent.click(await screen.findByRole("button", { name: /· Complete$/ }));
    fireEvent.click(await screen.findByRole("button", { name: `Add ${name} to ${label} review` }));
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(1));
    const request = upload.mock.calls[0]?.[0];
    expect(request?.method).toBe("POST");
    const headers = new Headers(request?.headers);
    expect(headers.get("X-Panam-Workspace-Owner")).toBe(OWNER);
    expect(headers.has("Content-Type")).toBe(false);
    expect(await screen.findByText(reviewName)).toBeInTheDocument();
  },
);

it("renders the unified Financial Imports entry point with local manual PDF and sender-only sources", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => {
      if (input === ENDPOINT)
        return Response.json({
          email: "synthetic@example.invalid",
          connection: "connected",
          rules: [],
          targets: [],
          active: null,
          history: [],
          moreHistory: false,
        });
      return Response.json({});
    }),
  );

  render(<FinancialImports />);

  // Unified entry point: Sources (sender rules) + Review + local manual PDF.
  expect(await screen.findByText("Manual PDF statements (local)")).toBeInTheDocument();
  expect(await screen.findByLabelText(/PDF statements/)).toBeInTheDocument();
  expect(await screen.findByText("Saved import rules")).toBeInTheDocument();
  expect(await screen.findByRole("button", { name: /Add rule/ })).toBeInTheDocument();

  // Local manual path is present and distinct from the cloud Gmail flow.
  expect(screen.getByText(/Local candidates are never silently transferred/)).toBeInTheDocument();
});
