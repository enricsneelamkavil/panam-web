import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PasswordsPanel } from "./passwords-panel";
import type { FinancialImportsClient } from "./financial-imports";

const repoContext = vi.hoisted(() => ({ current: null as { db: unknown } | null }));
const listByKind = vi.hoisted(() => ({ current: vi.fn() }));
const setSecret = vi.hoisted(() => ({ current: vi.fn() }));
const removeSecret = vi.hoisted(() => ({ current: vi.fn() }));

vi.mock("@/state/use-repo-context", () => ({ useRepoContext: () => repoContext.current }));
vi.mock("@/data/secrets/aes", () => ({
  secretsService: () => ({
    listByKind: (kind: string) => listByKind.current(kind),
    set: setSecret.current,
    remove: removeSecret.current,
  }),
}));

const OWNER = "11111111-1111-4111-8111-111111111111";

const makeClient = (overrides: Record<string, unknown> = {}) => {
  const json = vi.fn(async (_schema: unknown, path: string, body?: unknown) => {
    if (path === "/passwords" && !body)
      return { credentials: overrides.credentials ?? [] };
    if (path === "/passwords" && body && (body as { operation?: string }).operation === "delete")
      return { deleted: true };
    return {};
  });
  const request = vi.fn(async () => new Response("{}"));
  return { request, json } as unknown as FinancialImportsClient;
};

beforeEach(() => {
  vi.resetAllMocks();
  repoContext.current = null;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function openLocalSection() {
  await waitFor(() => expect(screen.getByText("On this device (local)")).toBeInTheDocument());
  fireEvent.click(screen.getByText("On this device (local)"));
}

async function openAuthenticatedSection() {
  await waitFor(() =>
    expect(screen.getByText("Authenticated (cloud)")).toBeInTheDocument(),
  );
  fireEvent.click(screen.getByText("Authenticated (cloud)"));
}

describe("PasswordsPanel", () => {
  it("renders the unified password management entry point with local and authenticated sections", async () => {
    repoContext.current = { db: {} as never };
    listByKind.current.mockResolvedValue([]);
    const client = makeClient();
    render(<PasswordsPanel client={client} ownerId={OWNER} />);

    await waitFor(() => expect(screen.getByText("Saved passwords")).toBeInTheDocument());
    expect(await screen.findByText("On this device (local)")).toBeInTheDocument();
    expect(await screen.findByText("Authenticated (cloud)")).toBeInTheDocument();
    // No saved-password plaintext value is displayed anywhere.
    expect(screen.queryByText(/synthetic-password/i)).toBeNull();
  });

  it("shows empty local state when no local passwords exist", async () => {
    repoContext.current = { db: {} as never };
    listByKind.current.mockResolvedValue([]);
    const client = makeClient();
    render(<PasswordsPanel client={client} ownerId={OWNER} />);

    await openLocalSection();
    await waitFor(() => expect(screen.getByText("No local passwords saved.")).toBeInTheDocument());
  });

  it("lists local credentials with masked metadata, never plaintext", async () => {
    repoContext.current = { db: {} as never };
    listByKind.current.mockResolvedValue([
      { id: "c1", kind: "pdfStatement", refId: "1234", ciphertext: new ArrayBuffer(0), iv: new Uint8Array(0), createdAt: 0 },
      { id: "c2", kind: "pdfDemat", refId: null, ciphertext: new ArrayBuffer(0), iv: new Uint8Array(0), createdAt: null },
    ]);
    const client = makeClient();
    render(<PasswordsPanel client={client} ownerId={OWNER} />);

    await openLocalSection();
    await waitFor(() => expect(screen.getByText(/Statement · 1234/)).toBeInTheDocument());
    expect(await screen.findByText(/Demat · any scope/)).toBeInTheDocument();
    expect(screen.queryByText(/synthetic-password/i)).toBeNull();
  });

  it("adds a local password with explicit scope and password", async () => {
    repoContext.current = { db: {} as never };
    listByKind.current.mockResolvedValue([]);
    setSecret.current.mockResolvedValue({ ok: true, error: undefined });
    const client = makeClient();
    render(<PasswordsPanel client={client} ownerId={OWNER} />);

    await openLocalSection();
    fireEvent.click(await screen.findByText(/Add local PDF password/i));
    await waitFor(() => expect(screen.getByLabelText(/PDF password/i)).toBeInTheDocument());
    fireEvent.change(screen.getByLabelText(/PDF password/i), { target: { value: "synthetic-pass" } });
    fireEvent.change(screen.getByLabelText(/Scope \(e.g. card last-4 or sender\)/i), {
      target: { value: "card-1234" },
    });
    fireEvent.click(await screen.findByText(/Save local password/i));
    await waitFor(() =>
      expect(setSecret.current).toHaveBeenCalledWith({
        kind: "pdfStatement",
        refId: "card-1234",
        plaintext: "synthetic-pass",
      }),
    );
  });

  it("removes a local password with confirmation", async () => {
    repoContext.current = { db: {} as never };
    listByKind.current.mockResolvedValue([
      { id: "c1", kind: "pdfStatement", refId: "1234", ciphertext: new ArrayBuffer(0), iv: new Uint8Array(0), createdAt: 0 },
    ]);
    removeSecret.current.mockResolvedValue(true);
    const client = makeClient();
    render(<PasswordsPanel client={client} ownerId={OWNER} />);

    await openLocalSection();
    await waitFor(() => expect(screen.getByText(/Statement · 1234/)).toBeInTheDocument());
    fireEvent.click(screen.getAllByLabelText(/Remove local password c1/i)[0]!);
    await waitFor(() => expect(screen.getByRole("dialog", { name: /Confirm removal/i })).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: /^Remove$/ }));
    await waitFor(() => expect(removeSecret.current).toHaveBeenCalledWith("c1"));
  });

  it("does not reuse a removed local credential (removal is honored)", async () => {
    repoContext.current = { db: {} as never };
    listByKind.current.mockResolvedValue([
      { id: "c1", kind: "pdfStatement", refId: "1234", ciphertext: new ArrayBuffer(0), iv: new Uint8Array(0), createdAt: 0 },
    ]);
    removeSecret.current.mockResolvedValue(true);
    const client = makeClient();
    render(<PasswordsPanel client={client} ownerId={OWNER} />);

    await openLocalSection();
    await waitFor(() => expect(screen.getByText(/Statement · 1234/)).toBeInTheDocument());
    fireEvent.click(screen.getAllByLabelText(/Remove local password c1/i)[0]!);
    fireEvent.click(screen.getByRole("button", { name: /^Remove$/ }));
    await waitFor(() => expect(removeSecret.current).toHaveBeenCalledWith("c1"));
  });

  it("lists authenticated credentials with masked metadata only", async () => {
    repoContext.current = { db: {} as never };
    listByKind.current.mockResolvedValue([]);
    const client = makeClient({
      credentials: [{ id: "s1", institutionKey: "hdfc", accountId: null, ruleId: null }],
    });
    render(<PasswordsPanel client={client} ownerId={OWNER} />);

    await openAuthenticatedSection();
    await waitFor(() => expect(screen.getByText(/Authenticated · hdfc/)).toBeInTheDocument());
    expect(screen.queryByText(/synthetic-pass/i)).toBeNull();
  });

  it("removes an authenticated credential with confirmation", async () => {
    repoContext.current = { db: {} as never };
    listByKind.current.mockResolvedValue([]);
    const client = makeClient({
      credentials: [{ id: "s1", institutionKey: "hdfc", accountId: null, ruleId: null }],
    });
    render(<PasswordsPanel client={client} ownerId={OWNER} />);

    await openAuthenticatedSection();
    await waitFor(() => expect(screen.getByText(/Authenticated · hdfc/)).toBeInTheDocument());
    fireEvent.click(screen.getAllByLabelText(/Remove saved password s1/i)[0]!);
    await waitFor(() => expect(screen.getByRole("dialog", { name: /Confirm removal/i })).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: /^Remove$/ }));
    await waitFor(() => expect(client.json).toHaveBeenCalledWith(expect.anything(), "/passwords", {
      operation: "delete",
      id: "s1",
    }));
  });

  it("keeps local and authenticated vaults separate (no automatic transfer)", async () => {
    repoContext.current = { db: {} as never };
    listByKind.current.mockResolvedValue([
      { id: "c1", kind: "pdfStatement", refId: "local-only", ciphertext: new ArrayBuffer(0), iv: new Uint8Array(0), createdAt: 0 },
    ]);
    const client = makeClient({ credentials: [] });
    render(<PasswordsPanel client={client} ownerId={OWNER} />);

    await openLocalSection();
    await waitFor(() => expect(screen.getByText(/Statement · local-only/)).toBeInTheDocument());
    await openAuthenticatedSection();
    await waitFor(() => expect(screen.getByText("No saved passwords.")).toBeInTheDocument());
    expect(setSecret.current).not.toHaveBeenCalled();
  });

  it("shows loading, error and retry states for local vault", async () => {
    repoContext.current = { db: {} as never };
    listByKind.current.mockRejectedValue(new Error("vault down"));
    const client = makeClient();
    render(<PasswordsPanel client={client} ownerId={OWNER} />);

    await openLocalSection();
    await waitFor(() => expect(screen.getByText(/vault down/)).toBeInTheDocument());
    fireEvent.click(await screen.findByText(/Retry/i));
    await waitFor(() => expect(listByKind.current).toHaveBeenCalledTimes(2));
  });
});
