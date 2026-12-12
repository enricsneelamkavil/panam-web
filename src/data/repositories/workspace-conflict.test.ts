import { webcrypto } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { importV1Backup } from "../backup/restore";
import { sha256 } from "../cloud/migration";
import { workspaceText, type Workspace } from "../cloud/workspace";
import { deleteDatabase, openDatabase } from "../db/open";
import { PanamDatabase } from "../db/schema";
import { loadFixture } from "../testing/harness";
import { setAppLockPassphrase } from "@/integrations/app-lock";
import { verifyLocalAppLock } from "./app-lock";
import {
  captureWorkspace,
  cloudWorkspaceName,
  hydrateWorkspace,
  WorkspaceSessionChanged,
  type WorkspaceAccess,
} from "./cloud-workspace";
import {
  downloadedWorkspaceSelected,
  downloadedWorkspaceSelection,
  legacyWorkspaceOwner,
} from "./local-workspace";
import { createRepoContext, type RepoContext } from "./run";
import { checkpointKey, conflictKey, parkedPrefix, queuePrefix } from "./sync-outbox";
import { unitOfWorkFor } from "./unit-of-work";
import {
  exportReviewedOriginal,
  reviewWorkspaceConflict,
  selectReviewedWorkspace,
  WorkspaceReviewStale,
} from "./workspace-conflict";

const owner = "00000000-0000-4000-8000-000000000001";
const other = "00000000-0000-4000-8000-000000000002";
const epoch = "00000000-0000-4000-8000-000000000003";
const cloudName = cloudWorkspaceName(owner);
const candidate = { name: "panam", legacyOwner: undefined, selection: undefined };
const transport = vi.fn<typeof fetch>();
const mode = vi.hoisted(() => ({ readiness: false }));
vi.mock("@/lib/app-lock-mode", () => ({
  get appLockReadinessEnabled() {
    return mode.readiness;
  },
}));
const digestOf = (workspace: Workspace) =>
  sha256(new TextEncoder().encode(workspaceText(workspace)));

let local: RepoContext;
let original: Workspace;
let remote: Workspace;
let digest: string;
let receipt: { id: string; digest: string } | null;
let sessionOwner: string | null;
let revision: number;
let access: WorkspaceAccess;

function endpoint(path: RequestInfo | URL, init?: RequestInit) {
  expect(init?.method ?? "GET").toBe("GET");
  if (path === "/api/session")
    return sessionOwner
      ? Response.json({ ownerId: sessionOwner, guest: true })
      : new Response(null, { status: 401 });
  if (path === "/api/workspace/status")
    return Response.json({ ownerId: owner, committed: receipt });
  if (path === "/api/workspace")
    return Response.json({
      ownerId: owner,
      id: epoch,
      digest,
      workspace: remote,
      checkpoint: { epoch, revision },
    });
  throw new Error("Unexpected workspace request");
}

async function review() {
  const result = await reviewWorkspaceConflict(owner, candidate, access);
  if (!result) throw new Error("Expected a cloud workspace");
  return result;
}

beforeEach(async () => {
  mode.readiness = false;
  const { signal } = new AbortController();
  access = { signal, check: () => signal.throwIfAborted() };
  vi.stubGlobal("crypto", webcrypto);
  vi.stubGlobal(
    "fetch",
    transport.mockReset().mockImplementation(async (...args) => endpoint(...args)),
  );
  const opened = await openDatabase({ name: "panam" });
  if (!opened.ok) throw new Error(opened.error.message);
  local = createRepoContext(opened.value.db);
  expect((await importV1Backup(local.db, loadFixture("backup-v1-full.json"))).ok).toBe(true);
  original = await captureWorkspace(local);

  remote = structuredClone(original);
  const account = remote.backup.accounts[0]!;
  const previousId = account.id;
  // Keep the same counts and balances while changing an identity and all its references.
  const replaceId = (value: string) =>
    value.replaceAll(JSON.stringify(previousId), '"cl6-cloud-account"');
  remote = JSON.parse(replaceId(workspaceText(remote))) as Workspace;
  remote.backup.accounts.sort((a, b) => (a.id < b.id ? -1 : 1));
  digest = await digestOf(remote);
  receipt = { id: epoch, digest };
  revision = 0;
  sessionOwner = owner;
});

afterEach(async () => {
  local.db.close();
  await Promise.all([
    deleteDatabase(candidate.name),
    deleteDatabase(cloudName),
    deleteDatabase("panam-b1-device"),
  ]);
  vi.unstubAllGlobals();
});

describe("workspace conflict selection", () => {
  it("preserves distinct sets of exact IDs, links and balances even when summaries match", async () => {
    const reviewed = await review();
    expect(reviewed.local.report.counts).toEqual(reviewed.cloud.report.counts);
    expect(reviewed.local.report.netWorth).toEqual(reviewed.cloud.report.netWorth);
    expect(reviewed.local.report.cardDue).toEqual(reviewed.cloud.report.cardDue);
    expect(await downloadedWorkspaceSelection(owner)).toBeUndefined();
    expect(await legacyWorkspaceOwner()).toBeUndefined();
    await selectReviewedWorkspace(reviewed, true, access);
    expect(await downloadedWorkspaceSelection(owner)).toBe(true);
    expect(await legacyWorkspaceOwner()).toBe(owner);
    expect(await downloadedWorkspaceSelection(other)).toBeUndefined();
    expect(workspaceText(await captureWorkspace(local))).toBe(workspaceText(original));
    const cache = new PanamDatabase(cloudName);
    try {
      expect(workspaceText(await captureWorkspace(createRepoContext(cache)))).toBe(
        workspaceText(remote),
      );
      expect((await cache.meta.get(checkpointKey))?.value).toEqual({ epoch, revision });
    } finally {
      cache.close();
    }
  });

  it("exports only the original and chooses it independently without installing the cloud copy", async () => {
    const reviewed = await review();
    const backup = JSON.parse(await exportReviewedOriginal(reviewed, access));
    expect(backup.accounts).toEqual(original.backup.accounts);
    expect(backup.transactions).toEqual(original.backup.transactions);
    expect(backup.schemaVersion).toBe(2);
    expect(backup).not.toHaveProperty("secrets");
    expect(await downloadedWorkspaceSelection(owner)).toBeUndefined();
    await selectReviewedWorkspace(reviewed, false, access);
    expect(await downloadedWorkspaceSelection(owner)).toBe(false);
    expect(await legacyWorkspaceOwner()).toBe(owner);
    expect(await PanamDatabase.exists(cloudName)).toBe(false);
  });

  it("requires current original-workspace proof to export a protected CL6 snapshot", async () => {
    mode.readiness = true;
    const passphrase = "synthetic-cl6-passphrase";
    await setAppLockPassphrase(local, passphrase);
    const reviewed = await review();
    await expect(exportReviewedOriginal(reviewed, access)).rejects.toThrow("must be resolved");
    let locked = false;
    const checkProtection = () => {
      if (locked) throw new Error("Workspace locked.");
    };
    const grant = await verifyLocalAppLock(
      local,
      { databaseName: "panam", ownerId: null },
      passphrase,
      checkProtection,
    );
    const backup = await exportReviewedOriginal(reviewed, access, grant);
    expect(JSON.parse(backup).accounts).toEqual(original.backup.accounts);
    expect(backup).not.toContain(grant.credentialId);
    locked = true;
    await expect(exportReviewedOriginal(reviewed, access, grant)).rejects.toThrow(
      "Workspace locked",
    );
    locked = false;
    await local.db.secrets.delete(grant.credentialId);
    await expect(exportReviewedOriginal(reviewed, access, grant)).rejects.toThrow(
      "must be resolved",
    );
  });

  it("keeps pending commands, conflicts and the current revision in an installed owner replica", async () => {
    const checkpoint = { epoch, revision: 0 };
    await hydrateWorkspace(owner, remote, digest, checkpoint);
    const cache = new PanamDatabase(cloudName);
    try {
      await unitOfWorkFor(cache).people.create({ name: "Pending cloud-only edit" });
      await cache.meta.bulkPut([
        { key: conflictKey, value: { reason: "fixture conflict" } },
        { key: parkedPrefix + "fixture", value: { id: "parked-fixture" } },
      ]);
      const meta = await cache.meta.toArray();
      expect(meta.some(({ key }) => key.startsWith(queuePrefix))).toBe(true);
      const previous = workspaceText(await captureWorkspace(createRepoContext(cache)));
      await selectReviewedWorkspace(await review(), true, access);
      expect(await cache.meta.toArray()).toEqual(meta);
      expect(workspaceText(await captureWorkspace(createRepoContext(cache)))).toBe(previous);
      expect(workspaceText(await captureWorkspace(local))).toBe(workspaceText(original));
    } finally {
      cache.close();
    }
  });

  it("requires an owner-verified absence and rejects request failures or inconsistent cloud status", async () => {
    for (const status of [403, 404, 503]) {
      transport.mockResolvedValueOnce(Response.json({ error: "Unavailable" }, { status }));
      await expect(review()).rejects.toThrow();
    }
    transport.mockRejectedValueOnce(new TypeError("Network failed"));
    await expect(review()).rejects.toThrow("Network failed");
    transport.mockResolvedValueOnce(new Response(null, { status: 401 }));
    await expect(review()).rejects.toBeInstanceOf(WorkspaceSessionChanged);
    transport
      .mockResolvedValueOnce(Response.json({ ownerId: owner, committed: receipt }))
      .mockResolvedValueOnce(
        Response.json({ error: "No cloud workspace has been migrated." }, { status: 404 }),
      );
    await expect(review()).rejects.toBeInstanceOf(WorkspaceReviewStale);
    receipt = null;
    await expect(reviewWorkspaceConflict(owner, candidate, access)).resolves.toBeNull();
    expect(await downloadedWorkspaceSelection(owner)).toBeUndefined();
  });

  it("rejects a changed local snapshot, cloud revision or selection without overriding either workspace", async () => {
    const reviewed = await review();
    revision = 1;
    await expect(selectReviewedWorkspace(reviewed, true, access)).rejects.toBeInstanceOf(
      WorkspaceReviewStale,
    );
    revision = 0;

    await unitOfWorkFor(local.db).settings.update({ salaryDay: 23 });
    await expect(exportReviewedOriginal(reviewed, access)).rejects.toBeInstanceOf(
      WorkspaceReviewStale,
    );
    await expect(selectReviewedWorkspace(reviewed, true, access)).rejects.toBeInstanceOf(
      WorkspaceReviewStale,
    );

    const updated = await review();
    await downloadedWorkspaceSelected(owner, false);
    await expect(selectReviewedWorkspace(updated, true, access)).rejects.toBeInstanceOf(
      WorkspaceReviewStale,
    );
    expect(await downloadedWorkspaceSelection(owner)).toBe(false);
    expect(await PanamDatabase.exists(cloudName)).toBe(false);
  });

  it("keeps an interrupted repair of an unavailable selected cache from activating that cache", async () => {
    await downloadedWorkspaceSelected(owner, true);
    const reviewed = await reviewWorkspaceConflict(
      owner,
      { ...candidate, selection: true },
      access,
    );
    expect(reviewed).not.toBeNull();
    let downloads = 0;
    transport.mockImplementation(async (...args) => {
      if (args[0] === "/api/workspace" && ++downloads === 2)
        throw new TypeError("Final server read failed");
      return endpoint(...args);
    });
    await expect(selectReviewedWorkspace(reviewed!, true, access)).rejects.toThrow(
      "Final server read failed",
    );
    expect(await PanamDatabase.exists(cloudName)).toBe(true);
    expect(await downloadedWorkspaceSelection(owner)).toBeUndefined();
    expect(await legacyWorkspaceOwner()).toBeUndefined();
    expect(workspaceText(await captureWorkspace(local))).toBe(workspaceText(original));
  });

  it("allows the original while retaining the mismatched cache and all pending work", async () => {
    await hydrateWorkspace(owner, original, await digestOf(original), {
      epoch: other,
      revision: 3,
    });
    const cache = new PanamDatabase(cloudName);
    try {
      await unitOfWorkFor(cache).people.create({ name: "Pending edit in the mismatched copy" });
      await cache.meta.put({ key: conflictKey, value: { reason: "fixture conflict" } });
      const meta = await cache.meta.toArray();
      const cached = workspaceText(await captureWorkspace(createRepoContext(cache)));
      const reviewed = await review();
      await expect(selectReviewedWorkspace(reviewed, true, access)).rejects.toBeInstanceOf(
        WorkspaceReviewStale,
      );
      expect(await downloadedWorkspaceSelection(owner)).toBeUndefined();
      await selectReviewedWorkspace(reviewed, false, access);
      expect(await downloadedWorkspaceSelection(owner)).toBe(false);
      expect(await legacyWorkspaceOwner()).toBe(owner);
      expect((await cache.meta.get(checkpointKey))?.value).toEqual({ epoch: other, revision: 3 });
      expect(await cache.meta.toArray()).toEqual(meta);
      expect(workspaceText(await captureWorkspace(createRepoContext(cache)))).toBe(cached);
      expect(workspaceText(await captureWorkspace(local))).toBe(workspaceText(original));
    } finally {
      cache.close();
    }
  });

  it("blocks changed session owners and databases bound to someone else", async () => {
    const reviewed = await review();
    sessionOwner = other;
    await expect(selectReviewedWorkspace(reviewed, true, access)).rejects.toBeInstanceOf(
      WorkspaceSessionChanged,
    );
    await expect(exportReviewedOriginal(reviewed, access)).rejects.toBeInstanceOf(
      WorkspaceSessionChanged,
    );
    sessionOwner = owner;
    await legacyWorkspaceOwner(other);
    await expect(selectReviewedWorkspace(reviewed, false, access)).rejects.toBeInstanceOf(
      WorkspaceReviewStale,
    );
    await expect(
      reviewWorkspaceConflict(owner, { ...candidate, legacyOwner: other }, access),
    ).rejects.toBeInstanceOf(WorkspaceReviewStale);
    expect(await legacyWorkspaceOwner()).toBe(other);
    expect(await downloadedWorkspaceSelection(owner)).toBeUndefined();
  });
});
