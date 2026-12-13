import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

import { withTestDatabase } from "@/data/testing/harness";
import { createRepoContext, type RepoContext } from "@/data/repositories/run";
import { investmentsRepository } from "@/data/repositories/investments";
import { investment } from "@/domain/testing/factories";
import { makeValuation } from "@/domain/services/investment-valuation";
import { InvestmentDetail } from "./investment-detail";

let mocks: { context: RepoContext | null; searchParams: URLSearchParams };

vi.mock("@/state/use-repo-context", () => ({
  useRepoContext: () => mocks.context,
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
    expect(
      screen.getByText(/Displaying the previously accepted value/),
    ).toBeInTheDocument();
  });
});

it("renders the valuation metric with no conflict indicator when history is unambiguous", async () => {
  await withTestDatabase(async (db) => {
    mocks.context = createRepoContext(db);
    const created = await seedUnambiguous(mocks.context!);
    mocks.searchParams = new URLSearchParams("id=" + created.id);

    render(<InvestmentDetail />);

    await waitFor(() =>
      expect(screen.getByText(/Valuation · 2026-06-10/)).toBeInTheDocument(),
    );
    expect(screen.queryByText(/Valuation conflict/)).not.toBeInTheDocument();
  });
});
