import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

import type { AppLockReadiness } from "@/data/repositories/app-lock";
import { AppLockReadinessGate } from "./app-lock-readiness";

const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  verify: vi.fn(),
}));

vi.mock("@/data/repositories/app-lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/data/repositories/app-lock")>()),
  withAppLockDatabase: (name: string, action: (repo: { name: string }) => unknown) =>
    action({ name }),
  readAppLockPrompt: async (...args: unknown[]) => ({
    readiness: await mocks.read(...args),
    recoveryCandidate: false,
  }),
  verifyLocalAppLock: mocks.verify,
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const ownerA = "5252859c-1f0d-4b87-b403-3c4442e51e25";
const ownerB = "579529bb-90b5-4c19-a085-048bfe49c641";
const credential = { credentialId: "synthetic-record", revision: "synthetic-revision" };

function workspace(ownerId: string, checkAccess?: () => void) {
  return (
    <AppLockReadinessGate
      scope={{ ownerId, databaseName: `panam-cloud-${ownerId}` }}
      minutes={0}
      {...(checkAccess ? { checkAccess } : {})}
    >
      {() => <p>Financial fixture {ownerId}</p>}
    </AppLockReadinessGate>
  );
}

beforeEach(() => {
  mocks.read.mockReset();
  mocks.verify.mockReset();
});

it("keeps financial children unmounted until readiness resolves", async () => {
  const started = deferred<AppLockReadiness>();
  mocks.read.mockReturnValue(started.promise);
  let rendered = false;
  function Ledger() {
    rendered = true;
    return <p>Synthetic balance</p>;
  }
  render(
    <AppLockReadinessGate scope={{ ownerId: null, databaseName: "panam" }}>
      {() => <Ledger />}
    </AppLockReadinessGate>,
  );
  expect(screen.getByRole("status")).toHaveTextContent("Checking local protection");
  expect(rendered).toBe(false);
  await act(async () => started.resolve({ status: "unconfigured", disabled: null }));
  expect(await screen.findByText("Synthetic balance")).toBeVisible();
});

it("discards a pending A unlock after A → B → A switches", async () => {
  const verification = deferred<typeof credential>();
  mocks.read.mockImplementation((_ctx, scope: { ownerId: string }) =>
    scope.ownerId === ownerA
      ? Promise.resolve({ status: "configured", ...credential })
      : Promise.resolve({ status: "unconfigured", disabled: null }),
  );
  mocks.verify.mockReturnValueOnce(verification.promise);
  const view = render(workspace(ownerA));
  fireEvent.change(await screen.findByLabelText("App lock passphrase"), {
    target: { value: "synthetic-passphrase" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Unlock with passphrase" }));
  expect(mocks.verify).toHaveBeenCalledOnce();
  view.rerender(workspace(ownerB));
  expect(await screen.findByText(`Financial fixture ${ownerB}`)).toBeVisible();
  view.rerender(workspace(ownerA));
  await screen.findByLabelText("App lock passphrase");
  await act(async () => verification.resolve(credential));
  expect(screen.queryByText(`Financial fixture ${ownerA}`)).toBeNull();
  expect(screen.getByRole("heading", { name: "Panam is locked" })).toBeVisible();
});

it("checks a revoked cloud session again after asynchronous authentication", async () => {
  const verification = deferred<typeof credential>();
  mocks.read.mockResolvedValue({ status: "configured", ...credential });
  mocks.verify.mockReturnValueOnce(verification.promise);
  let authorized = true;
  const check = () => {
    if (!authorized) throw new Error("Session changed.");
  };
  render(workspace(ownerA, check));
  fireEvent.change(await screen.findByLabelText("App lock passphrase"), {
    target: { value: "synthetic-passphrase" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Unlock with passphrase" }));
  authorized = false;
  await act(async () => verification.resolve(credential));
  expect(await screen.findByRole("alert")).toHaveTextContent("Session changed");
  expect(screen.queryByText(`Financial fixture ${ownerA}`)).toBeNull();
});
