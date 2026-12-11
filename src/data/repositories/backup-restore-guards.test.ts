import { expect, it } from "vitest";
import { createHash } from "node:crypto";
import { createTestDatabase } from "@/data/testing/harness";
import { workspaceText } from "@/data/cloud/workspace";
import { PanamDatabase } from "@/data/db/schema";
import { backupRepository } from "./backup";
import { captureWorkspace, cloudWorkspaceName, hydrateWorkspace } from "./cloud-workspace";
import { downloadedWorkspaceSelected, legacyWorkspaceOwner } from "./local-workspace";
import { createRepoContext } from "./run";
import { unitOfWorkFor } from "./unit-of-work";
import { queuePrefix } from "./sync-outbox";

it("preserves device credentials and owner bindings on local restore and blocks replacement of a queued cloud copy", async () => {
  const source = await createTestDatabase();
  const original = await createTestDatabase();
  const owner = crypto.randomUUID();
  const cloud = new PanamDatabase(cloudWorkspaceName(owner));
  try {
    const fixture = unitOfWorkFor(source.db);
    await fixture.accounts.create({ name: "Backup bank", type: "bank", balanceMinor: 20_001 });
    const workspace = await captureWorkspace(fixture.ctx);
    const checkpoint = { epoch: crypto.randomUUID(), revision: 3 };
    const digest = createHash("sha256").update(workspaceText(workspace)).digest("hex");
    await hydrateWorkspace(owner, workspace, digest, checkpoint);
    await unitOfWorkFor(cloud).people.create({ name: "Pending edit" });
    const beforeCloud = await captureWorkspace(createRepoContext(cloud));
    const beforeMeta = await cloud.meta.toArray();
    expect(beforeMeta.filter(({ key }) => key.startsWith(queuePrefix))).toHaveLength(1);
    await legacyWorkspaceOwner(owner);
    await downloadedWorkspaceSelected(owner, true);

    const credential = {
      id: crypto.randomUUID(),
      kind: "pdfStatement" as const,
      ciphertext: new Uint8Array([1, 2, 3]).buffer,
      iv: new Uint8Array(12),
      createdAt: 1,
    };
    await original.db.secrets.put(credential);
    async function storedCredential() {
      const row = (await original.db.secrets.get(credential.id))!;
      return {
        ...row,
        ciphertext: Array.from(new Uint8Array(row.ciphertext)),
        iv: Array.from(row.iv),
      };
    }
    const beforeCredential = await storedCredential();
    expect(beforeCredential.ciphertext).toEqual([1, 2, 3]);
    const raw = await backupRepository(fixture.ctx).exportJson("v2");
    expect(raw).not.toContain(credential.id);
    expect((await backupRepository(createRepoContext(original.db)).restore(raw)).ok).toBe(true);
    expect(await storedCredential()).toEqual(beforeCredential);
    expect(await legacyWorkspaceOwner()).toBe(owner);
    expect(await downloadedWorkspaceSelected(owner)).toBe(true);

    const backup = backupRepository(createRepoContext(cloud));
    for (const response of [await backup.restore(raw), await backup.reset()])
      expect(response).toMatchObject({ ok: false, error: { code: "storage.cloud-copy" } });
    expect(await captureWorkspace(createRepoContext(cloud))).toEqual(beforeCloud);
    expect(await cloud.meta.toArray()).toEqual(beforeMeta);
  } finally {
    await cloud.delete();
    await source.destroy();
    await original.destroy();
  }
});
