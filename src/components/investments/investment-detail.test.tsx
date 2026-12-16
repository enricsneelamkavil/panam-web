import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import type { ReactNode } from "react";

import { withTestDatabase } from "@/data/testing/harness";
import { createRepoContext, type RepoContext } from "@/data/repositories/run";
import { investmentsRepository } from "@/data/repositories/investments";
import { account, investment } from "@/domain/testing/factories";
import { makeValuation } from "@/domain/services/investment-valuation";
import { InvestmentDetail } from "./investment-detail";

let mocks: { context: RepoContext | null; searchParams: URLSearchParams };

vi.mock("@/state/use-repo-context", () => ({
  useRepoContext: () => mocks.context,
}));
vi.mock("@/state/app-init", () => ({
  useAppInit: () => ({ settings: { amountsHidden: false } }),
}));
vi.mock("../ui/context-panel", () => ({
  ContextPanel: ({ children }: { children: ReactNode }) => <dialog open>{children}</dialog>,
}));
vi.mock("next/navigation", () => ({
  useSearchParams: () => mocks.searchParams as URLSearchParams,
  useRouter: () => ({ push: vi.fn() }),
}));

beforeEach(() => {
  mocks = { context: null, searchParams: new URLSearchParams() };
});

async function seedConflicting(ctx: RepoContext) {
  return investmentsRepository(ctx).create({
    ...investment(),
    name: "Reliance",
    currentValueMinor: 1_200_000,
    lastValuationDate: "2026-06-01",
    valuations: [
      makeValuation({
        id: "v1",
        source: undefined,
        valuationDate: "2026-06-10",
        marketValueMinor: 1_200_000,
        confirmed: true,
      }),
      makeValuation({
        id: "v2",
        source: undefined,
        valuationDate: "2026-06-10",
        marketValueMinor: 1_300_000,
        confirmed: true,
      }),
    ],
  });
}

async function seedUnambiguous(ctx: RepoContext) {
  return investmentsRepository(ctx as never).create({
    ...investment(),
    name: "Reliance",
    currentValueMinor: 1_500_000,
    lastValuationDate: "2026-06-10",
    valuations: [
      makeValuation({
        id: "v1",
        source: undefined,
        valuationDate: "2026-06-10",
        marketValueMinor: 1_500_000,
        confirmed: true,
      }),
    ],
  });
}

it("shows an unresolved valuation conflict and the previously accepted value", async () => {
  await withTestDatabase(async (db) => {
    mocks.context = createRepoContext(db);
    const created = await seedConflicting(mocks.context!);
    mocks.searchParams = new URLSearchParams("id=" + created.id);

    render(<InvestmentDetail />);

    await waitFor(() =>
      expect(screen.getByText(/Valuation conflict on 2026-06-10/)).toBeInTheDocument(),
    );
    expect(screen.getByText(/Displaying the previously accepted value/)).toBeInTheDocument();
  });
});

it("renders the valuation metric with no conflict indicator when history is unambiguous", async () => {
  await withTestDatabase(async (db) => {
    mocks.context = createRepoContext(db);
    const created = await seedUnambiguous(mocks.context!);
    mocks.searchParams = new URLSearchParams("id=" + created.id);

    render(<InvestmentDetail />);

    await waitFor(() => expect(screen.getByText(/Valuation · 2026-06-10/)).toBeInTheDocument());
    expect(screen.queryByText(/Valuation conflict/)).not.toBeInTheDocument();
  });
});

it("reviews a source gross discrepancy before explicitly confirming a funded purchase", async () => {
  await withTestDatabase(async (db) => {
    mocks.context = createRepoContext(db, { now: () => Date.UTC(2026, 6, 1) });
    const funding = account({ name: "Purchase funding", balanceMinor: 200_000 });
    await db.accounts.add(funding);
    const holding = await investmentsRepository(mocks.context).create({
      ...investment(),
      accountId: funding.id,
      amountMinor: 0,
    });
    mocks.searchParams = new URLSearchParams("id=" + holding.id);
    render(<InvestmentDetail />);

    fireEvent.click(await screen.findByRole("button", { name: "Record purchase" }));
    fireEvent.change(screen.getByLabelText("Purchase type"), { target: { value: "funded" } });
    await screen.findByRole("option", { name: funding.name });
    fireEvent.change(screen.getByLabelText("Units"), { target: { value: "10.123" } });
    fireEvent.change(screen.getByLabelText("Unit price (₹)"), { target: { value: "98.76" } });
    fireEvent.change(screen.getByLabelText(/Source-reported gross/), { target: { value: "1000" } });
    fireEvent.click(screen.getByText("All charges are listed, including when there were none"));
    expect(await db.transactions.count()).toBe(0);

    fireEvent.change(screen.getByLabelText("Confirm gross used for accounting"), {
      target: { value: "reported" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Review purchase" }));
    expect(
      await screen.findByRole("button", { name: "Confirm and post debit" }),
    ).toBeInTheDocument();
    expect(await db.transactions.count()).toBe(0);
    expect((await db.accounts.get(funding.id))?.balanceMinor).toBe(200_000);

    fireEvent.click(screen.getByRole("button", { name: "Confirm and post debit" }));
    expect(await screen.findByRole("link", { name: "Funding debit" })).toBeInTheDocument();
    expect((await db.accounts.get(funding.id))?.balanceMinor).toBe(100_000);
    expect(await db.transactions.count()).toBe(1);
    expect((await db.investments.get(holding.id))?.acquisition?.lots[0]).toMatchObject({
      quantity: "10.123",
      unitPriceDecimal: "98.76",
      grossAmountMinor: 100_000,
      confirmedGrossAmountMinor: 100_000,
    });
  });
});

it("attests existing units, previews FIFO and charges, and posts proceeds only on confirmation", async () => {
  await withTestDatabase(async (db) => {
    mocks.context = createRepoContext(db, { now: () => Date.UTC(2026, 6, 1) });
    const proceeds = account({ name: "Proceeds account", balanceMinor: 200_000 });
    await db.accounts.add(proceeds);
    const holding = await investmentsRepository(mocks.context).create(
      investment({
        accountId: proceeds.id,
        amountMinor: 100_000,
        acquisition: {
          quantityComplete: false,
          costComplete: false,
          lots: [
            {
              id: "synthetic",
              acquiredOn: "2026-06-01",
              quantity: "2",
              grossAmountMinor: 1000,
              directCharges: { complete: true, items: [] },
            },
          ],
        },
      }),
    );
    mocks.searchParams = new URLSearchParams("id=" + holding.id);
    render(<InvestmentDetail />);

    fireEvent.click(await screen.findByRole("button", { name: "Review acquisition units" }));
    expect(screen.getByText("2026-06-01 · 2 units")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Confirm complete acquisition units" }));
    fireEvent.click(await screen.findByRole("button", { name: "Record disposal" }));
    fireEvent.change(screen.getByLabelText("Units sold"), { target: { value: "0.5" } });
    fireEvent.change(screen.getByLabelText("Execution price (₹)"), { target: { value: "20.25" } });
    fireEvent.change(screen.getByLabelText("Reported gross (₹)"), { target: { value: "10" } });
    fireEvent.change(screen.getByLabelText("Gross to use for accounting"), {
      target: { value: "reported" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add charge" }));
    fireEvent.change(screen.getByLabelText("Charge 1 description"), {
      target: { value: "Brokerage" },
    });
    fireEvent.change(screen.getByLabelText("Charge 1 amount (₹)"), { target: { value: "0.15" } });
    fireEvent.change(screen.getByLabelText("Proceeds"), { target: { value: "funded" } });
    await screen.findByRole("option", { name: proceeds.name });
    fireEvent.click(screen.getByRole("button", { name: "Review disposal" }));
    const confirm = await screen.findByRole("button", { name: "Confirm and post proceeds" });
    expect(screen.getByText("FIFO allocations")).toBeInTheDocument();
    expect(screen.getByText(/Lot 2026-06-01 · 0.5 units/)).toBeInTheDocument();
    expect(await db.transactions.count()).toBe(0);
    expect((await db.accounts.get(proceeds.id))?.balanceMinor).toBe(200_000);

    fireEvent.click(confirm);
    expect(await screen.findByRole("link", { name: "Proceeds credit" })).toBeInTheDocument();
    expect(screen.getByText("Remaining units")).toBeInTheDocument();
    expect(screen.getByText("1.5")).toBeInTheDocument();
    expect(await db.transactions.count()).toBe(1);
    expect((await db.accounts.get(proceeds.id))?.balanceMinor).toBe(200_985);
    const saved = (await db.investments.get(holding.id))!;
    expect(saved.acquisition).toEqual({ ...holding.acquisition, quantityComplete: true });
    expect(saved.disposals?.[0]).toMatchObject({
      quantity: "0.5",
      calculatedGrossMinor: 1013,
      confirmedGrossAmountMinor: 1000,
      netProceedsMinor: 985,
      allocatedCostMinor: 250,
      realizedGainMinor: 735,
    });
  });
});

it("reviews and confirms a non-cash transfer and shows its history on both holdings", async () => {
  await withTestDatabase(async (db) => {
    mocks.context = createRepoContext(db, { now: () => Date.UTC(2026, 6, 1) });
    const repo = investmentsRepository(mocks.context);
    const isin = "INE009A01029";
    const source = await repo.create(investment({
      name: "Source fund", isin,
      currentValueMinor: 5000,
      lastValuationDate: "2026-06-28",
      acquisition: {
        quantityComplete: true, costComplete: false,
        lots: [{ id: "source-lot", acquiredOn: "2026-03-01", quantity: "3" }],
      },
    }));
    const destination = await repo.create(investment({ name: "Destination fund", isin, amountMinor: 0 }));
    await repo.create(investment({ name: "Unidentified fund", amountMinor: 0 }));
    mocks.searchParams = new URLSearchParams("id=" + source.id);
    const view = render(<InvestmentDetail />);

    fireEvent.click(await screen.findByRole("button", { name: "Transfer units" }));
    await screen.findByRole("option", { name: "Destination fund" });
    expect(screen.queryByRole("option", { name: "Unidentified fund" })).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Destination holding"), { target: { value: destination.id } });
    fireEvent.click(screen.getByText("I confirm the destination held zero units before this transfer"));
    fireEvent.change(screen.getByLabelText("Units to transfer"), { target: { value: "1.25" } });
    fireEvent.click(screen.getByRole("button", { name: "Review transfer" }));
    expect(await screen.findByText(/Acquired 2026-03-01 · 1.25 units · Cost unknown/)).toBeInTheDocument();
    expect((await repo.get(source.id))?.transfers).toBeUndefined();
    fireEvent.click(screen.getByRole("button", { name: "Confirm transfer" }));
    expect(await screen.findByRole("link", { name: "Destination holding" }))
      .toHaveAttribute("href", `/investments/detail?id=${destination.id}`);
    expect(await db.transactions.count()).toBe(0);
    expect((await repo.get(source.id))?.currentValueMinor).toBe(5000);
    fireEvent.click(screen.getByRole("button", { name: "Edit holding & valuation" }));
    expect(await screen.findByLabelText(/Current value/)).toHaveValue("");
    expect(screen.getByLabelText("Last valuation date")).toHaveValue("");

    view.unmount();
    mocks.searchParams = new URLSearchParams("id=" + destination.id);
    render(<InvestmentDetail />);
    expect(await screen.findByRole("link", { name: "Source holding" }))
      .toHaveAttribute("href", `/investments/detail?id=${source.id}`);
    expect(screen.getByText(/1.25 units received/)).toBeInTheDocument();
  });
});
