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
