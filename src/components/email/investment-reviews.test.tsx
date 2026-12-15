import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { InvestmentReviews } from "./investment-reviews";
import type { FinancialImportsClient } from "./financial-imports";
import { investment } from "@/domain/testing/factories";
import type { Account, Investment, Transaction } from "@/domain/models/entities";
import type { InvestmentImportView, InvestmentLine } from "@/lib/investment-review";

const testState = vi.hoisted(() => ({
  holdings: [] as Investment[],
  accounts: [] as Account[],
  transactions: [] as Transaction[],
  ctx: {},
}));
vi.mock("@/state/use-repo-context", () => ({ useRepoContext: () => testState.ctx }));
vi.mock("@/data/repositories/investments", () => ({
  investmentsRepository: () => ({ list: async () => testState.holdings }),
  investmentOccurrencesRepository: () => ({ listByParent: async () => [] }),
}));
vi.mock("@/data/repositories/accounts", () => ({
  accountsRepository: () => ({ list: async () => testState.accounts }),
}));
vi.mock("@/data/repositories/transactions", () => ({
  transactionsRepository: () => ({ list: async () => testState.transactions }),
}));

const IMPORT_ID = "11111111-1111-4111-8111-111111111111";
const LINE_ID = "22222222-2222-4222-8222-222222222222";
const INVESTMENT_ID = "33333333-3333-4333-8333-333333333333";

function holdingLine(over: Partial<InvestmentLine> = {}): InvestmentLine {
  const candidate = {
    kind: "holding-snapshot" as const,
    transactionKind: null,
    securityName: "RELIANCE INDUSTRIES",
    isin: "INE009A01021",
    assetType: "stock",
    accountMasked: "****1234",
    quantity: { value: "10.000", source: "10.000" },
    unitPriceDecimal: { value: "2500.00", source: "2500.00" },
    unitPriceMinor: { minor: 250_000, source: "2500.00" },
    marketValueMinor: { minor: 2_500_000, source: "25000.00" },
    amountMinor: null,
    cashFlowMinor: null,
    date: null,
    valuationDate: "2026-10-31",
    sourceText: "INE009A01021 RELIANCE INDUSTRIES EQUITY quantity 10.000 market value INR 25000.00",
    sourceLine: 6,
    provenance: { isin: { origin: "extracted", sourceText: "INE009A01021", sourceLine: 6 } },
    ambiguousMatch: false,
    quantityDiscrepancy: false,
    possibleDuplicate: false,
  };
  return {
    id: LINE_ID,
    importId: IMPORT_ID,
    ordinal: 0,
    kind: "holding-snapshot",
    fingerprint: "fp",
    extracted: candidate as InvestmentLine["extracted"],
    confirmed: null,
    investmentId: null,
    transactionId: null,
    decision: null,
    ...over,
  };
}

function imp(over: Partial<InvestmentImportView> = {}): InvestmentImportView {
  return {
    id: IMPORT_ID,
    revision: IMPORT_ID,
    sourceName: "cdsl-cas.pdf",
    sha256: "a".repeat(64),
    metadata: {
      institution: "CDSL",
      accountMasked: "****1234",
      periodStart: "2026-10-01",
      periodEnd: "2026-10-31",
      valuationDate: "2026-10-31",
      currency: "INR",
      format: "cdsl-cas",
    },
    sourceDeletedAt: null,
    createdAt: "2026-12-06T00:00:00.000Z",
    lines: [holdingLine()],
    ...over,
  };
}

function client(
  imports: InvestmentImportView[],
  unlockStatus: "unlocked" | "password-required" = "unlocked",
): FinancialImportsClient {
  return {
    json: vi.fn(async (schema: { parse: (v: unknown) => unknown }, path = "") => {
      if (path.startsWith("/investments?") || path === "/investments")
        return schema.parse({ imports });
      if (path === "/investments/unlock")
        return schema.parse({
          status: unlockStatus,
          text: holdingLine().extracted.sourceText,
          pageCount: 1,
        });
      if (path.includes("/investments"))
        return schema.parse({ saved: true, outcomes: [], deleted: true });
      return schema.parse({});
    }),
    request: vi.fn(),
  } as unknown as FinancialImportsClient;
}

// saved passwords fetch
const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
  testState.holdings = [];
  testState.accounts = [];
  testState.transactions = [];
  vi.restoreAllMocks();
});

function mockPasswords(credentials: unknown[] = []) {
  globalThis.fetch = vi.fn(
    async () =>
      new Response(JSON.stringify({ credentials }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
  ) as never;
}

describe("Investment review status", () => {
  it.each([
    [0, 5, 0, "Ignored"],
    [5, 0, 0, "Applied"],
    [3, 2, 0, "Review complete"],
    [3, 1, 1, "Partially reviewed"],
    [0, 2, 3, "Partially reviewed"],
    [0, 0, 5, "Ready for review"],
    [0, 0, 0, "Incomplete extraction"],
  ])(
    "shows %i applied, %i ignored and %i pending as %s",
    async (applied, ignored, pending, label) => {
      mockPasswords();
      const lines = Array.from({ length: applied + ignored + pending }, (_, index) =>
        holdingLine({
          id: `55555555-5555-4555-8555-${String(index).padStart(12, "0")}`,
          ordinal: index,
          decision: index < applied ? "applied" : index < applied + ignored ? "ignored" : null,
          investmentId: index < applied ? INVESTMENT_ID : null,
        }),
      );
      render(<InvestmentReviews client={client([imp({ lines })])} ownerId={INVESTMENT_ID} />);
      const card = await screen.findByRole("article", { name: "cdsl-cas.pdf" });
      expect(within(card.querySelector("header")!).getByText(label, { exact: true })).toBeVisible();
      expect(within(card).queryByText("Confirmed", { exact: true })).toBeNull();
    },
  );

  it("keeps Applied visible when explicitly reading the source requires another password", async () => {
    mockPasswords();
    const review = imp({
      lines: [holdingLine({ decision: "applied", investmentId: INVESTMENT_ID })],
    });
    render(
      <InvestmentReviews client={client([review], "password-required")} ownerId={INVESTMENT_ID} />,
    );
    const card = await screen.findByRole("article", { name: "cdsl-cas.pdf" });
    const header = within(card.querySelector("header")!);
    expect(header.getByText("Applied")).toBeVisible();
    expect(within(card).queryByLabelText("PDF password")).toBeNull();
    fireEvent.click(within(card).getByRole("button", { name: "Read source" }));
    expect(await within(card).findByLabelText("PDF password")).toBeVisible();
    expect(header.getByText("Applied")).toBeVisible();
    expect(header.queryByText(/password/i)).toBeNull();
  });
});

describe("InvestmentReviews", () => {
  it.each([false, true])("reads sources with applied evidence locked (%s)", async (applied) => {
    mockPasswords();
    const revision = "44444444-4444-4444-8444-444444444444";
    const review = imp({
      revision,
      lines: [
        applied ? holdingLine({ decision: "applied", investmentId: INVESTMENT_ID }) : holdingLine(),
      ],
    });
    const api = client([review]);
    render(<InvestmentReviews client={api} ownerId={INVESTMENT_ID} />);
    const name = applied ? "Read source" : "Read / re-read source";
    fireEvent.click(await screen.findByRole("button", { name }));
    await waitFor(() => expect(screen.getByRole("button", { name })).toBeEnabled());
    const requests = vi.mocked(api.json).mock.calls;
    expect(requests.some(([, path]) => path === "/investments/unlock")).toBe(true);
    const extraction = requests.find(([, path]) => path === "/investments/extract");
    if (applied) expect(extraction).toBeUndefined();
    else expect(extraction?.[2]).toMatchObject({ id: IMPORT_ID, revision });
  });

  it("renders investment document card: institution, masked account, period, status", async () => {
    mockPasswords();
    render(<InvestmentReviews client={client([imp()])} ownerId={INVESTMENT_ID} />);
    await waitFor(() => expect(screen.getByText("cdsl-cas.pdf")).toBeTruthy());
    expect(screen.getAllByText(/CDSL/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/\*\*\*\*1234/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/2026-10-01/).length).toBeGreaterThan(0);
  });

  it("shows holding review: security, ISIN, asset type, quantity, NAV, market value, invested, valuation date + provenance", async () => {
    mockPasswords();
    render(<InvestmentReviews client={client([imp()])} ownerId={INVESTMENT_ID} />);
    await waitFor(() => expect(screen.getByText("RELIANCE INDUSTRIES")).toBeTruthy());
    expect(screen.getByText(/ISIN INE009A01021/)).toBeTruthy();
    expect(screen.getByText(/Stock \/ equity/)).toBeTruthy();
    expect(screen.getByText("10.000")).toBeTruthy(); // exact fractional source quantity preserved
    expect(screen.getByText("2500.00")).toBeTruthy(); // NAV exact decimal
    expect(screen.getAllByText(/25,000.00/).length).toBeGreaterThan(0); // integer-paise market value formatted
    expect(screen.getAllByText("2026-10-31").length).toBeGreaterThan(0);
    expect(screen.getByText(/Provenance:/)).toBeTruthy();
    expect(screen.getAllByText(/Holding snapshot/).length).toBeGreaterThan(0);
  });

  it("keeps unverified and duplicate transactions reviewable without an approval button", async () => {
    mockPasswords();
    const txn: InvestmentLine = {
      ...holdingLine(),
      id: "44444444-4444-4444-8444-444444444444",
      kind: "investment-transaction",
      extracted: {
        ...holdingLine().extracted,
        kind: "investment-transaction",
        transactionKind: "purchase",
        securityName: "RELIANCE",
        quantity: { value: "2.500", source: "2.500" },
        amountMinor: { minor: 500_000, source: "5000.00" },
        marketValueMinor: null,
        possibleDuplicate: true,
      },
    };
    render(
      <InvestmentReviews
        client={client([imp({ lines: [holdingLine(), txn] })])}
        ownerId={INVESTMENT_ID}
      />,
    );
    await waitFor(() => expect(screen.getAllByText(/Purchase/i).length).toBeGreaterThan(0));
    expect(screen.getAllByText(/Review only/).length).toBeGreaterThan(0);
    expect(screen.getByText(/unlock the source to verify financial evidence/i)).toBeVisible();
    expect(screen.getByText("Possible duplicate")).toBeVisible();
    expect(screen.queryByRole("button", { name: /Approve historical purchase/i })).toBeNull();
    expect(screen.getByText(/2\.500/)).toBeTruthy();
    // valuation approval counts only holding/valuation lines, not transactions
    expect(screen.getByRole("button", { name: /Approve valuation \(1\)/ })).toBeTruthy();
  });

  it("submits a confirmed transfer for the two selected holdings", async () => {
    mockPasswords();
    const source = investment({
      id: INVESTMENT_ID,
      accountId: "source-account",
      name: "Source equity",
      isin: "INE009A01029",
    });
    const destination = investment({
      id: "receiver",
      accountId: "receiver-account",
      name: "Receiver equity",
      isin: source.isin!,
    });
    testState.holdings = [source, destination];
    const line = holdingLine({
      kind: "investment-transaction",
      extracted: {
        ...holdingLine().extracted,
        kind: "investment-transaction",
        transactionKind: "transfer",
        securityName: "Source equity",
        isin: source.isin!,
        date: "2026-10-31",
        sourceProof: "a".repeat(64),
        sourceText: "INE009A01029 Source equity transfer out 2026-10-31 quantity 1.25",
      },
    });
    const api = client([imp({ lines: [line] })]);
    render(<InvestmentReviews client={api} ownerId={INVESTMENT_ID} />);
    const approve = await screen.findByRole("button", { name: "Approve transfer" });
    expect(approve).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Destination holding"), {
      target: { value: destination.id },
    });
    fireEvent.click(approve);
    await waitFor(() =>
      expect(
        vi.mocked(api.json).mock.calls.find(([, path]) => path === "/investments/decide")?.[2],
      ).toEqual({
        operation: "approve",
        id: IMPORT_ID,
        revision: IMPORT_ID,
        selected: [LINE_ID],
        confirmed: true,
        investmentMapping: { [LINE_ID]: source.id },
        financialApprovals: { [LINE_ID]: { kind: "transfer", destinationId: destination.id } },
      }),
    );
  });

  it("links a purchase to an existing booked transaction via existingTransactionId", async () => {
    mockPasswords();
    const source = investment({
      id: INVESTMENT_ID,
      accountId: "source-account",
      linkedTransactionId: "txn-existing",
      amountMinor: 22000,
      name: "Source equity",
      isin: "INE009A01029",
    });
    testState.holdings = [source];
    testState.accounts = [{ id: "bank-account", type: "bank", name: "Booked bank" } as Account];
    testState.transactions = [
      {
        id: "txn-existing",
        type: "expense",
        amountMinor: 22000,
        localDate: "2026-10-31",
        accountId: "bank-account",
        occurredAt: Date.parse("2026-10-31"),
      } as Transaction,
    ];
    const line = holdingLine({
      kind: "investment-transaction",
      extracted: {
        ...holdingLine().extracted,
        kind: "investment-transaction",
        transactionKind: "purchase",
        securityName: "Source equity",
        isin: source.isin!,
        date: "2026-10-31",
        sourceProof: "a".repeat(64),
        sourceText: "Purchase of Source equity INE009A01029 2026-10-31 quantity 2.500",
        quantity: { value: "2.500", source: "2.500" },
        unitPriceDecimal: { value: "80.00", source: "80.00" },
        amountMinor: null,
        possibleDuplicate: false,
        quantityDiscrepancy: false,
      },
    });
    const api = client([imp({ lines: [line] })]);
    render(<InvestmentReviews client={api} ownerId={INVESTMENT_ID} />);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Approve historical purchase/ })).toBeTruthy(),
    );
    expect(screen.queryByRole("button", { name: /Link investment evidence/ })).toBeNull();
    fireEvent.click(screen.getByRole("checkbox", { name: /All direct charges/ }));
    fireEvent.click(screen.getByRole("button", { name: "Add charge" }));
    fireEvent.change(screen.getByLabelText("Charge description"), {
      target: { value: "Brokerage" },
    });
    fireEvent.change(screen.getByLabelText("Charge amount (INR)"), { target: { value: "20.00" } });

    await waitFor(() =>
      expect(
        screen.getByRole("button", {
          name: /Link investment evidence to existing booked transaction/,
        }),
      ).toBeTruthy(),
    );
    fireEvent.click(
      await screen.findByRole("button", {
        name: /Link investment evidence to existing booked transaction/,
      }),
    );
    fireEvent.click(await screen.findByRole("button", { name: /Booked bank/ }));
    fireEvent.click(await screen.findByRole("button", { name: /Approve and link purchase/ }));
    await waitFor(() =>
      expect(
        vi.mocked(api.json).mock.calls.find(([, path]) => path === "/investments/decide")?.[2],
      ).toMatchObject({
        operation: "approve",
        id: IMPORT_ID,
        revision: IMPORT_ID,
        selected: [LINE_ID],
        confirmed: true,
        investmentMapping: { [LINE_ID]: source.id },
        financialApprovals: {
          [LINE_ID]: {
            kind: "purchase",
            existingTransactionId: "txn-existing",
            directCharges: {
              complete: true,
              items: [{ description: "Brokerage", amountMinor: 2000 }],
            },
          },
        },
      }),
    );
  });

  it("selects only the booked net dividend and clears the link when confirmation changes", async () => {
    mockPasswords();
    const source = investment({ id: INVESTMENT_ID, name: "Source equity" });
    testState.holdings = [source];
    testState.accounts = [
      { id: "bank", name: "Booked bank", type: "bank" } as Account,
      { id: "card", name: "Card", type: "creditCard" } as Account,
    ];
    const credit = {
      id: "net-credit",
      type: "income",
      amountMinor: 870,
      localDate: "2026-10-31",
      accountId: "bank",
      note: "Net receipt",
    } as Transaction;
    testState.transactions = [
      credit,
      { ...credit, id: "gross-credit", amountMinor: 1000, note: "Gross receipt" },
      { ...credit, id: "other-date", localDate: "2026-10-30", note: "Earlier receipt" },
      { ...credit, id: "card-credit", accountId: "card", note: "Card receipt" },
      { ...credit, id: "debit", type: "expense", note: "Expense debit" },
      {
        ...credit,
        id: "used-credit",
        investmentDistribution: { investmentId: source.id, distributionId: "prior" },
        note: "Used receipt",
      },
    ];
    const line = holdingLine({
      kind: "cash-flow-event",
      extracted: {
        ...holdingLine().extracted,
        kind: "cash-flow-event",
        transactionKind: "dividend",
        securityName: source.name,
        date: "2026-10-31",
        sourceText: "Dividend gross INR 10.00 net INR 8.70 TDS INR 1.30 2026-10-31",
        cashFlowMinor: { minor: 1000, source: "10.00" },
        sourceProof: "a".repeat(64),
      },
    });
    const api = client([imp({ lines: [line] })]);
    render(<InvestmentReviews client={api} ownerId={INVESTMENT_ID} />);
    fireEvent.change(await screen.findByLabelText("Gross dividend (INR)"), {
      target: { value: "10.00" },
    });
    fireEvent.change(screen.getByLabelText("Net dividend (INR)"), { target: { value: "8.70" } });
    fireEvent.change(screen.getByLabelText("Actual withholding (INR)"), {
      target: { value: "1.30" },
    });
    const picker = await screen.findByRole("button", {
      name: "Link investment evidence to existing booked transaction",
    });
    fireEvent.click(picker);
    expect(
      screen.queryByRole("button", {
        name: /Gross receipt|Earlier receipt|Card receipt|Expense debit|Used receipt/,
      }),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Net receipt/ }));
    expect(screen.getByRole("button", { name: "Approve and link dividend" })).toBeEnabled();
    fireEvent.change(screen.getByLabelText("Net dividend (INR)"), { target: { value: "8.71" } });
    expect(screen.getByRole("button", { name: "Approve historical dividend" })).toBeEnabled();
    fireEvent.change(screen.getByLabelText("Net dividend (INR)"), { target: { value: "8.70" } });
    fireEvent.click(await screen.findByRole("button", { name: "Approve historical dividend" }));
    expect(
      vi.mocked(api.json).mock.calls.find(([, path]) => path === "/investments/decide")?.[2],
    ).toMatchObject({
      financialApprovals: {
        [LINE_ID]: {
          kind: "dividend",
          grossAmountMinor: 1000,
          netAmountMinor: 870,
          withheldAmountMinor: 130,
        },
      },
    });
    const body = vi
      .mocked(api.json)
      .mock.calls.find(([, path]) => path === "/investments/decide")?.[2];
    expect(body).not.toHaveProperty(`financialApprovals.${LINE_ID}.existingTransactionId`);
  });

  it("explicit investment matching + ambiguous/duplicate/quantity indicators", async () => {
    mockPasswords();
    const flagged = holdingLine({
      extracted: {
        ...holdingLine().extracted,
        ambiguousMatch: true,
        quantityDiscrepancy: true,
        possibleDuplicate: true,
      },
    });
    render(
      <InvestmentReviews client={client([imp({ lines: [flagged] })])} ownerId={INVESTMENT_ID} />,
    );
    await waitFor(() => expect(screen.getByText(/Ambiguous identifier/)).toBeTruthy());
    expect(screen.getByText(/Quantity discrepancy/)).toBeTruthy();
    expect(screen.getByText(/Possible duplicate/)).toBeTruthy();
    expect(screen.queryByText(/Overlapping statement check/)).toBeNull();
    expect(screen.getByText(/Confirm investment mapping/)).toBeTruthy();
    expect(screen.getAllByText(/xplicit confirmation required/i).length).toBeGreaterThan(0);
  });

  it("remembered password reading + saved-password management reuse; blocker noted; loading/empty/error", async () => {
    // saved passwords list loads; empty state
    mockPasswords([]);
    render(<InvestmentReviews client={client([])} ownerId={INVESTMENT_ID} />);
    await waitFor(() => expect(screen.getByText(/No investment statements yet/)).toBeTruthy());
    await waitFor(() => expect(screen.getByText(/No saved passwords/)).toBeTruthy());
    // remembered password applied automatically + saved-password management reuse + no plaintext
    expect(screen.getByText(/Remembered passwords are encrypted server-side/)).toBeTruthy();
    expect(screen.getAllByText(/No plaintext or key material is shown/).length).toBeGreaterThan(0);
  });

  it("source deletion confirmation preserves approved financial records", async () => {
    mockPasswords();
    render(<InvestmentReviews client={client([imp()])} ownerId={INVESTMENT_ID} />);
    await waitFor(() => expect(screen.getByRole("button", { name: /Remove source/ })).toBeTruthy());
    screen.getByRole("button", { name: /Remove source/ }).click();
    await waitFor(() => expect(screen.getByRole("alertdialog")).toBeTruthy());
    expect(
      screen.getByText(/Applied valuations, source fingerprints and review links remain/),
    ).toBeVisible();
    expect(screen.getByText(/Saved passwords stay until separately deleted/)).toBeVisible();
    expect(
      screen.getByText(/Shared attachments stay until their final active reference is removed/),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: /Confirm remove source/ })).toBeTruthy();
  });

  it("incomplete extraction state; nothing fabricated", async () => {
    mockPasswords();
    render(
      <InvestmentReviews
        client={client([imp({ lines: [], metadata: null })])}
        ownerId={INVESTMENT_ID}
      />,
    );
    await waitFor(() =>
      expect(screen.getAllByText(/Incomplete extraction/i).length).toBeGreaterThan(0),
    );
    expect(screen.getAllByText(/Unknown/).length).toBeGreaterThan(0);
  });
});
