import { webcrypto } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { importV1Backup } from "../backup/restore";
import { sha256 } from "../cloud/migration";
import { validateWorkspace, workspaceText, type Workspace } from "../cloud/workspace";
import { deleteDatabase } from "../db/open";
import { PanamDatabase } from "../db/schema";
import { createTestDatabase, loadFixture, type TestDatabase } from "../testing/harness";
import { seedPresetCategories } from "./category-seeding";
import {
  bootstrapEmptyWorkspace,
  captureWorkspace,
  cloudWorkspaceName,
  downloadAndHydrateWorkspace,
  hasDownloadedWorkspace,
  localWorkspaceIsEmpty,
  selectHydratedWorkspace,
} from "./cloud-workspace";
import { downloadedWorkspaceSelected, downloadedWorkspaceSelection } from "./local-workspace";
import { createRepoContext } from "./run";
import { checkpointKey, conflictKey, queuePrefix } from "./sync-outbox";
import { unitOfWorkFor } from "./unit-of-work";

const interrupt = vi.hoisted(() => ({ afterRestore: vi.fn() }));
vi.mock("../backup/restore", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../backup/restore")>();
  return {
    ...actual,
    async importV2Backup(...args: Parameters<typeof actual.importV2Backup>) {
      const result = await actual.importV2Backup(...args);
      interrupt.afterRestore();
      return result;
    },
  };
});

const ownerId = "25c74285-cfa1-4260-9057-bb36b1b7f692";
const otherOwner = "43a96732-c797-4981-8026-9062fab224a1";
const id = "9c243af0-ca9c-4e6c-8f1b-181fe2a9815b";
const checkpoint = { epoch: id, revision: 7 };
const session = { ownerId, guest: true };
const transport = vi.fn<typeof fetch>();
let source: TestDatabase;
let local: TestDatabase;
let cache: PanamDatabase;
let controller: AbortController;

function access() {
  const { signal } = controller;
  return { signal, check: () => signal.throwIfAborted() };
}

function candidate() {
  return { name: local.name, legacyOwner: undefined, selection: undefined };
}

async function fingerprint(workspace: Workspace) {
  return sha256(new TextEncoder().encode(workspaceText(workspace)));
}

async function envelope(workspace: Workspace) {
  return { ownerId, id, checkpoint, workspace, digest: await fingerprint(workspace) };
}

async function financialWorkspace() {
  expect((await importV1Backup(source.db, loadFixture("backup-v1-full.json"))).ok).toBe(true);
  return captureWorkspace(createRepoContext(source.db));
}

function downloadsWith(payload: unknown) {
  transport.mockImplementation(async (path) =>
    Response.json(path === "/api/session" ? session : payload),
  );
}

beforeEach(async () => {
  vi.stubGlobal("crypto", webcrypto);
  vi.stubGlobal("fetch", transport.mockReset());
  interrupt.afterRestore.mockReset();
  source = await createTestDatabase();
  local = await createTestDatabase();
  cache = new PanamDatabase(cloudWorkspaceName(ownerId));
  controller = new AbortController();
});

afterEach(async () => {
  cache.close();
  await Promise.all([
    source.destroy(),
    local.destroy(),
    deleteDatabase(cloudWorkspaceName(ownerId)),
    deleteDatabase("panam-b1-device"),
  ]);
  vi.unstubAllGlobals();
});

describe("verified workspace download", () => {
  it("preserves exact financial balances, IDs, linkages and checkpoint, and never reimports a cache with pending edits", async () => {
    const workspace = await financialWorkspace();
    downloadsWith(await envelope(workspace));
    expect(await downloadAndHydrateWorkspace(ownerId, access())).toBe("installed");
    expect(await hasDownloadedWorkspace(ownerId)).toBe(true);
    expect(workspace.backup.accounts.length).toBeGreaterThan(0);
    expect(workspace.backup.transactions.length).toBeGreaterThan(0);
    expect(workspaceText(await captureWorkspace(createRepoContext(cache)))).toBe(
      workspaceText(workspace),
    );
    expect((await cache.meta.get(checkpointKey))?.value).toEqual(checkpoint);

    await unitOfWorkFor(cache).settings.update({ salaryDay: 23 });
    const changes = await cache.meta.where(":id").startsWith(queuePrefix).toArray();
    expect(changes).toHaveLength(1);
    const conflict = { reason: "synthetic conflict" };
    await cache.meta.put({ key: conflictKey, value: conflict });

    expect(await downloadAndHydrateWorkspace(ownerId, access())).toBe("installed");
    expect(await selectHydratedWorkspace(ownerId, candidate(), access())).toBe(true);
    expect(await downloadedWorkspaceSelection(ownerId)).toBe(true);
    expect(await cache.meta.where(":id").startsWith(queuePrefix).toArray()).toEqual(changes);
    expect((await cache.meta.get(conflictKey))?.value).toEqual(conflict);
    expect((await cache.settings.get("app"))?.salaryDay).toBe(23);
    expect((await cache.meta.get(checkpointKey))?.value).toEqual(checkpoint);
  });

  it("preserves optional investment security identifiers through capture + hydrate", async () => {
    await financialWorkspace(); // baseline import into source.db
    await source.db.investments.add({
      id: "inv-m1-1",
      instrumentType: "stock",
      name: "Reliance",
      amountMinor: 100_000,
      date: "2026-01-01",
      note: "",
      isRecurring: false,
      isActive: true,
      isPaused: false,
      autopayEnabled: false,
      priorAmountMinor: 0,
      isin: "INE002A01018",
      symbol: "RELIANCE",
      createdAt: 1_772_000_000_000,
      updatedAt: 1_772_000_000_000,
      deviceId: "dev",
    });
    const workspace = await captureWorkspace(createRepoContext(source.db));
    const invested = workspace.backup.investments.find((row) => row.id === "inv-m1-1");
    expect(invested).toBeDefined();
    expect(invested?.isin).toBe("INE002A01018");
    expect(invested?.symbol).toBe("RELIANCE");

    downloadsWith(await envelope(workspace));
    await expect(downloadAndHydrateWorkspace(ownerId, access())).resolves.toBe("installed");
    const cached = await cache.investments.get("inv-m1-1");
    expect(cached?.isin).toBe("INE002A01018");
    expect(cached?.symbol).toBe("RELIANCE");
    expect(cached?.amountMinor).toBe(100_000);
  });

  it("propagates identity updates and explicit clearing through capture + hydrate", async () => {
    await financialWorkspace(); // baseline import into source.db
    await source.db.investments.add({
      id: "inv-m1-2",
      instrumentType: "stock",
      name: "TCS",
      amountMinor: 75_000,
      date: "2026-01-02",
      note: "",
      isRecurring: false,
      isActive: true,
      isPaused: false,
      autopayEnabled: false,
      priorAmountMinor: 0,
      isin: "INE467B01029",
      symbol: "TCS",
      createdAt: 1_772_000_000_000,
      updatedAt: 1_772_000_000_000,
      deviceId: "dev",
    });
    downloadsWith(await envelope(await captureWorkspace(createRepoContext(source.db))));
    await expect(downloadAndHydrateWorkspace(ownerId, access())).resolves.toBe("installed");

    // Identity update (symbol) and explicit clearing (isin) on the replica.
    // Dexie's UpdateSpec type omits explicit-undefined under
    // exactOptionalPropertyTypes; the runtime merge treats a present-undefined
    // key as a cleared property, which is exactly the contract under test.
    const identityPatch = { symbol: "TCS-EQ", isin: undefined } as unknown as Parameters<
      typeof cache.investments.update
    >[1];
    await cache.investments.update("inv-m1-2", identityPatch);
    const republished = await captureWorkspace(createRepoContext(cache));
    const row = republished.backup.investments.find((r) => r.id === "inv-m1-2");
    expect(row?.isin).toBeUndefined(); // cleared identity is dropped, never re-fabricated
    expect("isin" in (row ?? {})).toBe(false);
    expect(row?.symbol).toBe("TCS-EQ");
    expect(row?.amountMinor).toBe(75_000);

    // Round-trip the updated workspace back through publish → hydrate.
    downloadsWith(await envelope(republished));
    await expect(downloadAndHydrateWorkspace(ownerId, access())).resolves.toBe("installed");
    const rehydrated = await cache.investments.get("inv-m1-2");
    expect(rehydrated?.isin).toBeUndefined();
    expect("isin" in (rehydrated ?? {})).toBe(false);
    expect(rehydrated?.symbol).toBe("TCS-EQ");
    expect(rehydrated?.amountMinor).toBe(75_000);
  });

  it.each(["owner", "schema", "digest", "checkpoint"] as const)(
    "rejects an invalid %s without installing",
    async (invalid) => {
      const payload = await envelope(await captureWorkspace(createRepoContext(source.db)));
      const mutations = {
        owner: { ownerId: otherOwner },
        schema: { workspace: { version: 2 } },
        digest: { digest: "a".repeat(64) },
        checkpoint: { checkpoint: { ...checkpoint, epoch: otherOwner } },
      };
      downloadsWith({ ...payload, ...mutations[invalid] });
      await expect(downloadAndHydrateWorkspace(ownerId, access())).rejects.toThrow();
      expect(await hasDownloadedWorkspace(ownerId)).toBe(false);
      expect(await cache.settings.count()).toBe(0);
    },
  );

  it.each([401, 403, 404, 503])("rejects unconfirmed absence (HTTP %i)", async (status) => {
    transport.mockResolvedValue(Response.json({ error: "Endpoint unavailable." }, { status }));
    await expect(downloadAndHydrateWorkspace(ownerId, access())).rejects.toThrow();
    expect(await hasDownloadedWorkspace(ownerId)).toBe(false);
  });

  it("returns missing only for the authenticated absence response", async () => {
    transport.mockResolvedValue(
      Response.json({ error: "No cloud workspace has been migrated." }, { status: 404 }),
    );
    expect(await downloadAndHydrateWorkspace(ownerId, access())).toBe("missing");
  });

  it("rejects a changed server session before opening the installation transaction", async () => {
    const payload = await envelope(await financialWorkspace());
    transport.mockImplementation(async (path) =>
      Response.json(path === "/api/session" ? { ...session, ownerId: otherOwner } : payload),
    );
    await expect(downloadAndHydrateWorkspace(ownerId, access())).rejects.toThrow("changed");
    expect(await cache.accounts.count()).toBe(0);
    expect(await hasDownloadedWorkspace(ownerId)).toBe(false);
    expect(interrupt.afterRestore).not.toHaveBeenCalled();
  });

  it("aborts an interrupted install after financial writes and retries atomically", async () => {
    const workspace = await financialWorkspace();
    downloadsWith(await envelope(workspace));
    interrupt.afterRestore.mockImplementationOnce(() => controller.abort());
    await expect(downloadAndHydrateWorkspace(ownerId, access())).rejects.toThrow();
    expect(await cache.accounts.count()).toBe(0);
    expect(await cache.transactions.count()).toBe(0);
    expect(await cache.meta.get(checkpointKey)).toBeUndefined();
    expect(await hasDownloadedWorkspace(ownerId)).toBe(false);

    controller = new AbortController();
    await expect(downloadAndHydrateWorkspace(ownerId, access())).resolves.toBe("installed");
    expect(await cache.accounts.count()).toBe(workspace.backup.accounts.length);
    expect(await cache.transactions.count()).toBe(workspace.backup.transactions.length);
  });
});

describe("empty workspace bootstrap and selection", () => {
  it("publishes only defaults and presets, then installs the authoritative revision-zero copy", async () => {
    await local.db.jobRuns.add({ id: "synthetic", lastResult: "ok" });
    let published: Workspace | undefined;
    transport.mockImplementation(async (path, init) => {
      if (path === "/api/session") return Response.json(session);
      if (init?.method === "POST") {
        expect(new Headers(init.headers).get("x-panam-workspace-owner")).toBe(ownerId);
        published = validateWorkspace(JSON.parse(String(init.body)));
        return Response.json({ id, digest: await fingerprint(published), reconciled: true });
      }
      expect(published).toBeDefined();
      return Response.json({
        ...(await envelope(published!)),
        checkpoint: { epoch: id, revision: 0 },
      });
    });

    expect(await localWorkspaceIsEmpty(local.name)).toBe(true);
    expect(await bootstrapEmptyWorkspace(ownerId, candidate(), access())).toBe("installed");
    expect(await cache.categories.count()).toBe(21);
    expect(await cache.accounts.count()).toBe(0);
    expect(await cache.jobRuns.count()).toBe(0);
    expect(await local.db.jobRuns.count()).toBe(1);
    expect((await cache.meta.get(checkpointKey))?.value).toEqual({ epoch: id, revision: 0 });
  });

  it("downloads the authoritative winner after a concurrent bootstrap conflict", async () => {
    const workspace = await financialWorkspace();
    const winner = await envelope(workspace);
    transport.mockImplementation(async (path, init) => {
      if (path === "/api/session") return Response.json(session);
      return init?.method === "POST"
        ? Response.json({ error: "Workspace already present." }, { status: 409 })
        : Response.json(winner);
    });
    expect(await bootstrapEmptyWorkspace(ownerId, candidate(), access())).toBe("installed");
    expect(workspaceText(await captureWorkspace(createRepoContext(cache)))).toBe(
      workspaceText(workspace),
    );
  });

  it("does not publish if local financial writes arrive during bootstrap preparation", async () => {
    const workspace = await financialWorkspace();
    const account = workspace.backup.accounts[0]!;
    transport.mockImplementation(async (path) => {
      expect(path).toBe("/api/session");
      await local.db.accounts.add(account);
      return Response.json(session);
    });
    expect(await bootstrapEmptyWorkspace(ownerId, candidate(), access())).toBe("local");
    expect(await local.db.accounts.get(account.id)).toEqual(account);
    expect(transport).toHaveBeenCalledOnce();
    expect(await hasDownloadedWorkspace(ownerId)).toBe(false);
  });

  it("does not bootstrap over an incomplete cache holding unresolved financial changes", async () => {
    const command = { id: "queued" };
    await cache.meta.put({ key: queuePrefix + "1", value: command });
    transport.mockResolvedValue(Response.json(session));
    await expect(bootstrapEmptyWorkspace(ownerId, candidate(), access())).rejects.toThrow("kept");
    expect(transport.mock.calls.map(([path]) => path)).toEqual(["/api/session"]);
    expect((await cache.meta.get(queuePrefix + "1"))?.value).toEqual(command);
  });

  it("leaves a stale cloud selection locked if financial records arrive before installation", async () => {
    const workspace = await financialWorkspace();
    const payload = await envelope(workspace);
    const account = workspace.backup.accounts[0]!;
    await downloadedWorkspaceSelected(ownerId, true);
    transport.mockImplementation(async (path) => {
      if (path !== "/api/session") return Response.json(payload);
      await local.db.accounts.add(account);
      return Response.json(session);
    });
    expect(
      await downloadAndHydrateWorkspace(ownerId, access(), {
        ...candidate(),
        selection: true,
      }),
    ).toBe("local");
    expect(await local.db.accounts.get(account.id)).toEqual(account);
    expect(await downloadedWorkspaceSelection(ownerId)).toBe(true);
    expect(await hasDownloadedWorkspace(ownerId)).toBe(false);
  });

  it("preserves explicit local selection if it changes before automatic selection", async () => {
    downloadsWith(await envelope(await captureWorkspace(createRepoContext(source.db))));
    await downloadAndHydrateWorkspace(ownerId, access());
    await downloadedWorkspaceSelected(ownerId, false);
    await expect(selectHydratedWorkspace(ownerId, candidate(), access())).rejects.toThrow(
      "changed",
    );
    expect(await downloadedWorkspaceSelection(ownerId)).toBe(false);
    expect(await hasDownloadedWorkspace(ownerId)).toBe(true);
  });

  it("recognizes pristine presets but counts tombstones, custom categories and import review rows", async () => {
    await seedPresetCategories(createRepoContext(local.db));
    expect(await localWorkspaceIsEmpty(local.name)).toBe(true);
    const preset = (await local.db.categories.toArray())[0]!;
    await local.db.categories.update(preset.id, { deletedAt: 1 });
    expect(await localWorkspaceIsEmpty(local.name)).toBe(false);
    await local.db.categories.put({ ...preset, isPreset: false });
    expect(await localWorkspaceIsEmpty(local.name)).toBe(false);
    await local.db.categories.put(preset);
    await local.db.importBatches.add({
      id: "pending",
      kind: "statement",
      status: "review",
      createdAt: 1,
      sourceLabel: "Synthetic",
    });
    expect(await localWorkspaceIsEmpty(local.name)).toBe(false);
  });
});
