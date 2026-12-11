import { webcrypto } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { importV1Backup } from "../backup/restore";
import { workspaceText } from "../cloud/workspace";
import { deleteDatabase, openDatabase } from "../db/open";
import { PanamDatabase } from "../db/schema";
import { loadFixture } from "../testing/harness";
import { seedPresetCategories } from "./category-seeding";
import { captureWorkspace, cloudWorkspaceName, type WorkspaceAccess } from "./cloud-workspace";
import {
  downloadedWorkspaceSelected,
  downloadedWorkspaceSelection,
  legacyWorkspaceOwner,
} from "./local-workspace";
import {
  canOfferLocalMigration,
  publishReviewedWorkspace,
  reviewLocalMigration,
} from "./local-workspace-migration";
import { createRepoContext, type RepoContext } from "./run";
import { checkpointKey, queuePrefix } from "./sync-outbox";

const owner = "00000000-0000-4000-8000-000000000001";
const other = "00000000-0000-4000-8000-000000000002";
const epoch = "00000000-0000-4000-8000-000000000003";
const session = { ownerId: owner, guest: true };
const cloudName = cloudWorkspaceName(owner);
const transport = vi.fn<typeof fetch>();

let local: RepoContext;
let access: WorkspaceAccess;
let controller: AbortController;
let committed: { id: string; digest: string } | null;
let digest: string;
let payload: unknown;
let staged: boolean;

const start = "/api/workspace/migration/start";
const paths = () => transport.mock.calls.map(([path]) => String(path));

async function endpoint(path: RequestInfo | URL, init?: RequestInit) {
  const url = String(path);
  if (url === "/api/session") return Response.json(session);
  if (url === "/api/workspace/status") return Response.json({ ownerId: owner, committed });
  if (url === start) {
    digest = (JSON.parse(String(init?.body)) as { digest: string }).digest;
    return Response.json({ received: staged ? [0] : [] });
  }
  if (url.endsWith("/chunks/0")) {
    payload = JSON.parse(new TextDecoder().decode(init?.body as Uint8Array)) as unknown;
    staged = true;
    return Response.json({ received: 0 });
  }
  if (url.endsWith("/publish")) {
    committed = { id: epoch, digest };
    return Response.json({ ...committed, reconciled: true });
  }
  if (url === "/api/workspace") {
    return Response.json({
      ownerId: owner,
      id: epoch,
      digest,
      workspace: payload,
      checkpoint: { epoch, revision: 0 },
    });
  }
  throw new Error("Unexpected request");
}

async function withRecords() {
  expect((await importV1Backup(local.db, loadFixture("backup-v1-full.json"))).ok).toBe(true);
  return reviewLocalMigration(local, owner, access);
}

beforeEach(async () => {
  controller = new AbortController();
  const { signal } = controller;
  access = { signal, check: () => signal.throwIfAborted() };
  committed = null;
  digest = "";
  payload = undefined;
  staged = false;
  vi.stubGlobal("crypto", webcrypto);
  vi.stubGlobal("fetch", transport.mockReset().mockImplementation(endpoint));
  const result = await openDatabase({ name: "panam" });
  if (!result.ok) throw new Error(result.error.message);
  local = createRepoContext(result.value.db);
  await legacyWorkspaceOwner(owner);
});

afterEach(async () => {
  local.db.close();
  await Promise.all([
    deleteDatabase("panam"),
    deleteDatabase("panam-b1-device"),
    deleteDatabase(cloudName),
  ]);
  vi.unstubAllGlobals();
});

describe("explicit local migration", () => {
  it("ignores empty or preset-only workspaces without contacting the migration endpoint", async () => {
    expect(await canOfferLocalMigration(local, owner, access)).toBe(false);
    await seedPresetCategories(local);
    expect(await canOfferLocalMigration(local, owner, access)).toBe(false);
    expect(paths()).toEqual([]);
  });

  it("reviews meaningful local data and preserves facts, exact IDs, links, and explicit local selection", async () => {
    await downloadedWorkspaceSelected(owner, false);
    const preview = await withRecords();
    expect(await canOfferLocalMigration(local, owner, access)).toBe(true);
    expect(paths()).not.toContain(start);
    expect(preview.report.counts).toMatchObject({
      transactions: expect.any(Number),
      splitAllocations: 1,
      loans: 1,
    });
    expect(preview.report.balances.some((account) => account.balanceMinor !== 0)).toBe(true);
    const result = await publishReviewedWorkspace(local, owner, preview.body, access, vi.fn());
    expect(result).toEqual({ id: epoch, digest });
    const cloud = new PanamDatabase(cloudName);
    try {
      expect(workspaceText(await captureWorkspace(createRepoContext(cloud)))).toBe(preview.body);
      expect(workspaceText(await captureWorkspace(local))).toBe(preview.body);
      expect((await cloud.meta.get(checkpointKey))?.value).toEqual({ epoch, revision: 0 });
      expect(await downloadedWorkspaceSelection(owner)).toBe(false);
      expect(paths().filter((path) => path.endsWith("/publish"))).toHaveLength(1);
    } finally {
      cloud.close();
    }
  });

  it("preserves an existing different cloud copy without starting publication", async () => {
    const preview = await withRecords();
    committed = { id: epoch, digest: "a".repeat(64) };
    expect(await canOfferLocalMigration(local, owner, access)).toBe(false);
    await expect(reviewLocalMigration(local, owner, access)).rejects.toThrow("already has a cloud");
    await expect(
      publishReviewedWorkspace(local, owner, preview.body, access, vi.fn()),
    ).rejects.toThrow("differs");
    expect(paths()).not.toContain(start);
    expect(workspaceText(await captureWorkspace(local))).toBe(preview.body);
  });

  it.each(["after review", "during upload"])("rejects local changes %s", async (when) => {
    const preview = await withRecords();
    const change = () => local.db.settings.update("app", { salaryDay: 23 });
    if (when === "after review") await change();
    else
      transport.mockImplementation(async (path, init) => {
        if (String(path).endsWith("/chunks/0")) await change();
        return endpoint(path, init);
      });
    await expect(
      publishReviewedWorkspace(local, owner, preview.body, access, vi.fn()),
    ).rejects.toThrow("Local records changed");
    expect(paths().some((path) => path.endsWith("/publish"))).toBe(false);
    expect((await local.db.settings.get("app"))?.salaryDay).toBe(23);
  });

  it("accepts the same already committed receipt after interrupted staging and publication without new writes", async () => {
    const preview = await withRecords();
    let interruptChunk = true;
    let interruptPublish = true;
    transport.mockImplementation(async (path, init) => {
      const response = await endpoint(path, init);
      if (interruptChunk && String(path).endsWith("/chunks/0")) {
        interruptChunk = false;
        throw new TypeError("Lost chunk acknowledgement");
      }
      if (interruptPublish && String(path).endsWith("/publish")) {
        interruptPublish = false;
        throw new TypeError("Lost publish acknowledgement");
      }
      return response;
    });
    const publish = () => publishReviewedWorkspace(local, owner, preview.body, access, vi.fn());
    await expect(publish()).rejects.toThrow("Lost chunk");
    await expect(publish()).rejects.toThrow("Lost publish");
    await expect(publish()).resolves.toEqual({ id: epoch, digest });
    expect(paths().filter((path) => path.endsWith("/chunks/0"))).toHaveLength(1);
    expect(paths().filter((path) => path.endsWith("/publish"))).toHaveLength(1);
    expect(workspaceText(await captureWorkspace(local))).toBe(preview.body);
  });

  it("preserves the different workspace that appeared while staging", async () => {
    const preview = await withRecords();
    transport.mockImplementation(async (path, init) => {
      const response = await endpoint(path, init);
      if (String(path).endsWith("/chunks/0")) committed = { id: epoch, digest: "b".repeat(64) };
      return response;
    });
    await expect(
      publishReviewedWorkspace(local, owner, preview.body, access, vi.fn()),
    ).rejects.toThrow("differs");
    expect(paths().some((path) => path.endsWith("/publish"))).toBe(false);
    expect(paths()).not.toContain("/api/workspace");
  });

  it.each(["canceled", "signed out", "expired", "switched"])(
    "stops before final publication when %s",
    async (cause) => {
      const preview = await withRecords();
      transport.mockImplementation(async (path, init) => {
        if (staged && path === "/api/session") {
          if (cause === "signed out") return new Response(null, { status: 401 });
          if (cause === "expired") return Response.json({ ...session, expiresAt: 1 });
          if (cause === "switched") return Response.json({ ...session, ownerId: other });
        }
        const response = await endpoint(path, init);
        if (cause === "canceled" && String(path).endsWith("/chunks/0")) controller.abort();
        return response;
      });
      await expect(
        publishReviewedWorkspace(local, owner, preview.body, access, vi.fn()),
      ).rejects.toThrow();
      expect(paths().some((path) => path.endsWith("/publish"))).toBe(false);
      expect(workspaceText(await captureWorkspace(local))).toBe(preview.body);
    },
  );

  it.each(["status owner", "download owner", "publication digest", "download id"])(
    "refuses to install a workspace with an invalid %s",
    async (invalid) => {
      const preview = await withRecords();
      transport.mockImplementation(async (path, init) => {
        if (invalid === "status owner" && path === "/api/workspace/status")
          return Response.json({ ownerId: other, committed });
        const response = await endpoint(path, init);
        if (invalid === "publication digest" && String(path).endsWith("/publish"))
          return Response.json({ id: epoch, digest: "b".repeat(64), reconciled: true });
        if (path === "/api/workspace") {
          if (invalid === "download id")
            return Response.json({
              ownerId: owner,
              id: other,
              digest,
              workspace: payload,
              checkpoint: { epoch: other, revision: 0 },
            });
          if (invalid === "download owner")
            return Response.json({
              ownerId: other,
              id: epoch,
              digest,
              workspace: payload,
              checkpoint: { epoch, revision: 0 },
            });
        }
        return response;
      });
      await expect(
        publishReviewedWorkspace(local, owner, preview.body, access, vi.fn()),
      ).rejects.toThrow();
      const cloud = new PanamDatabase(cloudName);
      try {
        expect(await cloud.accounts.count()).toBe(0);
        expect(await downloadedWorkspaceSelection(owner)).toBeUndefined();
      } finally {
        cloud.close();
      }
    },
  );

  it("blocks unresolved local commands without clearing them", async () => {
    const preview = await withRecords();
    const command = { id: "pending-command" };
    await local.db.meta.put({ key: queuePrefix + "1", value: command });
    expect(await canOfferLocalMigration(local, owner, access)).toBe(false);
    await expect(
      publishReviewedWorkspace(local, owner, preview.body, access, vi.fn()),
    ).rejects.toThrow("pending");
    expect((await local.db.meta.get(queuePrefix + "1"))?.value).toEqual(command);
    expect(paths()).not.toContain(start);
  });
});
