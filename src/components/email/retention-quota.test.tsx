import { render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { RetentionControls } from "./retention-controls";
import type { FinancialImportsClient } from "./financial-imports";

const quota = { current: 5, soft: 4, hard: 8, remaining: 3, softExceeded: true, atHard: false };
const client = {
  json: vi.fn(async (schema: unknown, path: string) => {
    if (path === "/retention/objects/quota")
      return {
        sourceDocument: { ...quota },
        artwork: { ...quota, current: 0, softExceeded: false },
        temporary: { ...quota, current: 0, soft: 8, hard: 8 },
        individualPdfBytes: 4194304,
        individualArtworkBytes: 400000,
      };
    return {
      statementSourceBytes: 0,
      investmentSourceBytes: 0,
      stagedAttachmentBytes: 0,
      stagedEmailBodyBytes: 0,
      totalBytes: 0,
    };
  }),
  request: vi.fn(),
  owner: "owner",
} as unknown as FinancialImportsClient;

it("shows server-reported quota usage, soft warning and remaining capacity", async () => {
  render(<RetentionControls client={client} ownerId="owner" />);
  await waitFor(() => expect(screen.getByTestId("storage-quota")).toBeTruthy());
  expect(screen.getByText(/Retained source usage/)).toBeTruthy();
  expect(screen.getByText(/soft limit reached/)).toBeTruthy();
  expect(screen.getAllByText(/remaining/)).toBeTruthy();
});
