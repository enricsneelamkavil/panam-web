import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const runUnitOfWork = vi.hoisted(() => vi.fn());

vi.mock("@/data/repositories/unit-of-work", () => ({ runUnitOfWork }));
vi.mock("@/state/use-repo-context", () => ({ useRepoContext: () => ({}) }));
vi.mock("@/state/app-init", () => ({
  useAppInit: () => ({ settings: { amountsHidden: false } }),
}));
vi.mock("@/components/ui/context-panel", () => ({
  ContextPanel({
    title,
    children,
    onClose,
  }: {
    title: string;
    children: React.ReactNode;
    onClose: () => void;
  }) {
    return (
      <div role="dialog" aria-label={title}>
        {children}
        <button type="button" onClick={onClose}>
          Close
        </button>
      </div>
    );
  },
}));

vi.mock("@/data/repositories/people", () => ({
  peopleRepository: () => ({
    list: async () => [
      {
        id: "00000000-0000-4000-8000-000000000001",
        name: "Synthetic Person",
        createdAt: 1,
        updatedAt: 1,
        deviceId: "synthetic",
      },
    ],
  }),
}));
vi.mock("@/data/repositories/lending", () => ({
  lendingEntriesRepository: () => ({ list: async () => [] }),
}));

import { PeopleScreen } from "./people-screen";

describe("PeopleScreen inline actions", () => {
  beforeEach(() => {
    runUnitOfWork.mockReset();
  });

  it("communicates existing restricted-deletion reasons without changing confirmation safeguards", async () => {
    runUnitOfWork.mockRejectedValue({
      kind: "domain",
      code: "person.delete-restricted",
      message: "Cannot delete because linked repayment records must remain.",
    });
    render(<PeopleScreen />);

    const deleteButton = await screen.findByRole("button", { name: "Delete" });
    fireEvent.click(deleteButton);
    fireEvent.click(screen.getByRole("button", { name: "Confirm delete" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Cannot delete because linked repayment records must remain.");
    expect(screen.getByRole("button", { name: "Confirm delete" })).toBeVisible();
    expect(screen.queryByText("Manage person")).not.toBeInTheDocument();
  });

  it("falls back to a safe no-records-changed message for unknown errors", async () => {
    runUnitOfWork.mockRejectedValue(new Error("private storage detail"));
    render(<PeopleScreen />);
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm delete" }));
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Could not delete this person. No records were changed.",
      ),
    );
    expect(screen.getByRole("alert")).not.toHaveTextContent("private storage detail");
  });
});
