import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ReferencePlaceholder, type ReferencePlaceholderProps } from "./reference-placeholder";

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(window.location.search),
}));

const ID = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";

const props: ReferencePlaceholderProps = {
  title: "Transaction detail",
  route: "/flow/detail/",
  description: "View and edit a single transaction.",
  phase: "Phase 4",
  fields: [{ key: "id", kind: "uuid", label: "transaction ID" }],
  backHref: "/flow/",
  backLabel: "Back to Flow",
};

function setSearch(search: string) {
  window.history.replaceState(null, "", `/flow/detail/${search}`);
}

afterEach(() => {
  setSearch("");
});

describe("ReferencePlaceholder", () => {
  it("shows a missing-reference panel without loading data", async () => {
    setSearch("");
    render(<ReferencePlaceholder {...props} />);
    expect(await screen.findByRole("heading", { name: "Missing reference" })).toBeInTheDocument();
    expect(screen.getByText(/needs transaction ID/i)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to Flow" })).toHaveAttribute("href", "/flow");
  });

  it("shows an invalid-reference panel for a malformed UUID", async () => {
    setSearch("?id=sample");
    render(<ReferencePlaceholder {...props} />);
    expect(await screen.findByRole("heading", { name: "Invalid reference" })).toBeInTheDocument();
    expect(screen.getByText(/transaction ID in this link is not valid/i)).toBeInTheDocument();
  });

  it("renders the placeholder for a valid reference when no lookup exists", async () => {
    setSearch(`?id=${ID}`);
    render(<ReferencePlaceholder {...props} />);
    expect(
      await screen.findByRole("heading", { level: 1, name: "Transaction detail" }),
    ).toBeInTheDocument();
    // current intentionally-implemented UI: valid reference renders placeholder, no fabricated Reference id
    expect(screen.getByText("View and edit a single transaction.")).toBeInTheDocument();
    expect(screen.queryByText(`Reference: id=${ID}.`, { exact: false })).not.toBeInTheDocument();
  });

  it("renders the shared not-found state when lookup misses", async () => {
    setSearch(`?id=${ID}`);
    const lookup = vi.fn(() => false);
    render(<ReferencePlaceholder {...props} lookup={lookup} />);
    expect(await screen.findByRole("heading", { name: "Record not found" })).toBeInTheDocument();
    expect(lookup).toHaveBeenCalledWith({ id: ID });
  });

  it("renders the placeholder when lookup finds the record", async () => {
    setSearch(`?id=${ID}`);
    render(<ReferencePlaceholder {...props} lookup={() => Promise.resolve(true)} />);
    await waitFor(() =>
      expect(
        screen.getByRole("heading", { level: 1, name: "Transaction detail" }),
      ).toBeInTheDocument(),
    );
  });

  it("treats a throwing lookup as unknown", async () => {
    setSearch(`?id=${ID}`);
    render(
      <ReferencePlaceholder
        {...props}
        lookup={() => {
          throw new Error("storage unavailable");
        }}
      />,
    );
    expect(await screen.findByRole("heading", { name: "Record not found" })).toBeInTheDocument();
  });
});
