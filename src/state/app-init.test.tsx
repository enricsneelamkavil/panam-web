import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { deleteDatabase, openDatabase } from "@/data/db/open";
import { err, type AppError } from "@/lib/result";

import { AppInitProvider, useAppInit } from "./app-init";

let sequence = 0;

function uniqueDbName(): string {
  sequence += 1;
  return `panam-app-init-${sequence}-${Math.random().toString(36).slice(2, 8)}`;
}

function Consumer() {
  const app = useAppInit();
  return (
    <div>
      <span data-testid="status">{app.status}</span>
      <span data-testid="error">{app.errorMessage ?? ""}</span>
      <span data-testid="first-launch">{String(app.firstLaunch)}</span>
      <span data-testid="onboarding">{String(app.onboardingCompleted)}</span>
      <span data-testid="restoring">{String(app.restoring)}</span>
      <span data-testid="setting">{String(app.settings?.onboardingCompleted ?? false)}</span>
      <button type="button" data-testid="complete" onClick={() => void app.completeOnboarding()}>
        complete
      </button>
      <button type="button" data-testid="restoring-set" onClick={() => app.setRestoring(true)}>
        restoring
      </button>
    </div>
  );
}

const createdDbs: string[] = [];

afterEach(async () => {
  for (const name of createdDbs.splice(0)) {
    await deleteDatabase(name).catch(() => undefined);
  }
});

describe("AppInitProvider", () => {
  it("holds startup loading until a delayed IndexedDB open and settings read finish", async () => {
    const name = uniqueDbName();
    createdDbs.push(name);
    let releaseOpen!: () => void;
    const opened = new Promise<void>((resolve) => {
      releaseOpen = resolve;
    });
    const openDatabaseFn = async (options?: Parameters<typeof openDatabase>[0]) => {
      await opened;
      return openDatabase(options);
    };

    render(
      <AppInitProvider databaseName={name} openDatabaseFn={openDatabaseFn}>
        <Consumer />
      </AppInitProvider>,
    );

    expect(screen.getByTestId("status").textContent).toBe("loading");
    expect(screen.getByTestId("onboarding").textContent).toBe("false");
    releaseOpen();
    await waitFor(() => expect(screen.getByTestId("status").textContent).toBe("ready"));
    expect(screen.getByTestId("first-launch").textContent).toBe("true");
    expect(screen.getByTestId("error").textContent).toBe("");
  });

  it("initializes first-launch state from a real empty database", async () => {
    const name = uniqueDbName();
    createdDbs.push(name);

    render(
      <AppInitProvider databaseName={name}>
        <Consumer />
      </AppInitProvider>,
    );

    await waitFor(() => expect(screen.getByTestId("status").textContent).toBe("ready"));
    expect(screen.getByTestId("first-launch").textContent).toBe("true");
    expect(screen.getByTestId("onboarding").textContent).toBe("false");
    expect(screen.getByTestId("setting").textContent).toBe("false");
    expect(screen.getByTestId("error").textContent).toBe("");
  });

  it("keeps onboarding required after a fresh incomplete database is closed and reopened", async () => {
    const name = uniqueDbName();
    createdDbs.push(name);

    const first = render(
      <AppInitProvider databaseName={name}>
        <Consumer />
      </AppInitProvider>,
    );

    await waitFor(() => expect(screen.getByTestId("status").textContent).toBe("ready"));
    expect(screen.getByTestId("first-launch").textContent).toBe("true");
    expect(screen.getByTestId("onboarding").textContent).toBe("false");

    first.unmount();

    render(
      <AppInitProvider databaseName={name}>
        <Consumer />
      </AppInitProvider>,
    );

    await waitFor(() => expect(screen.getByTestId("status").textContent).toBe("ready"));
    // The schema was migrated on first open, but onboarding was not completed.
    expect(screen.getByTestId("first-launch").textContent).toBe("false");
    expect(screen.getByTestId("onboarding").textContent).toBe("false");
    expect(screen.getByTestId("setting").textContent).toBe("false");
  });

  it("persists onboarding completion through UnitOfWork + settings repository and restores it on reopen", async () => {
    const name = uniqueDbName();
    createdDbs.push(name);

    const first = render(
      <AppInitProvider databaseName={name}>
        <Consumer />
      </AppInitProvider>,
    );

    await waitFor(() => expect(screen.getByTestId("status").textContent).toBe("ready"));
    expect(screen.getByTestId("onboarding").textContent).toBe("false");

    fireEvent.click(screen.getByTestId("complete"));
    await waitFor(() => expect(screen.getByTestId("onboarding").textContent).toBe("true"));
    expect(screen.getByTestId("setting").textContent).toBe("true");

    first.unmount();

    render(
      <AppInitProvider databaseName={name}>
        <Consumer />
      </AppInitProvider>,
    );

    await waitFor(() => expect(screen.getByTestId("status").textContent).toBe("ready"));
    expect(screen.getByTestId("onboarding").textContent).toBe("true");
    expect(screen.getByTestId("first-launch").textContent).toBe("false");
    expect(screen.getByTestId("setting").textContent).toBe("true");
  });

  it("reports safe initialization failure state", async () => {
    const storageError: AppError = {
      kind: "storage",
      code: "storage.unavailable",
      message: "Local storage could not be opened.",
    };

    render(
      <AppInitProvider openDatabaseFn={async () => err(storageError)}>
        <Consumer />
      </AppInitProvider>,
    );

    await waitFor(() => expect(screen.getByTestId("status").textContent).toBe("error"));
    expect(screen.getByTestId("error").textContent).toBe("Local storage could not be opened.");
    expect(screen.getByTestId("onboarding").textContent).toBe("false");
  });

  it("exposes restore coordination without implementing restore UI", async () => {
    const name = uniqueDbName();
    createdDbs.push(name);

    render(
      <AppInitProvider databaseName={name}>
        <Consumer />
      </AppInitProvider>,
    );

    await waitFor(() => expect(screen.getByTestId("status").textContent).toBe("ready"));
    expect(screen.getByTestId("restoring").textContent).toBe("false");
    fireEvent.click(screen.getByTestId("restoring-set"));
    await waitFor(() => expect(screen.getByTestId("restoring").textContent).toBe("true"));
  });
});
