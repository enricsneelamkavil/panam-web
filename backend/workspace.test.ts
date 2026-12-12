import "fake-indexeddb/auto";
import { createHash } from "node:crypto";
import { S3Client } from "@aws-sdk/client-s3";
import { describe, expect, it, vi } from "vitest";

import { sortedStringify } from "../src/data/backup/json";
import { eventKey, diffRows, V1_ROUND_TRIP_IGNORES } from "../src/data/backup/diff";
import { importV1Backup } from "../src/data/backup/restore";
import { validateWorkspace, workspaceReport, workspaceText } from "../src/data/cloud/workspace";
import { deleteDatabase } from "../src/data/db/open";
import { PanamDatabase } from "../src/data/db/schema";
import {
  captureWorkspace,
  cloudWorkspaceName,
  hydrateWorkspace,
} from "../src/data/repositories/cloud-workspace";
import { createRepoContext } from "../src/data/repositories/run";
import { createTestDatabase, loadFixture } from "../src/data/testing/harness";
import { backendEnvironment } from "./env";
import { createApi } from "./index";
import { pool } from "./db";
import { syncService } from "./sync";
import { digest, workspaceService } from "./workspace";

const enabled = process.env.PANAM_B21_LIVE_TEST === "true";
const image =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jKZkAAAAASUVORK5CYII=";

it.skipIf(!process.env.PANAM_B1_TEST_DATABASE)(
  "verifies a legacy receipt and projects legacy job-only revisions without rewriting history",
  async () => {
    const url = new URL(process.env.PANAM_B1_TEST_DATABASE!);
    if (url.hostname !== "127.0.0.1" || !url.pathname.startsWith("/panam_b1_"))
      throw new Error("Requires disposable loopback PostgreSQL.");
    const operator = pool(url.toString());
    url.username = "panam_b1_app";
    const app = pool(url.toString());
    const storage = {
      client: new S3Client({ endpoint: "http://127.0.0.1:1", region: "us-east-1" }),
      bucket: "unused",
    };
    const source = await createTestDatabase();
    try {
      const owner = crypto.randomUUID();
      await operator.query("INSERT INTO panam.owners(id) VALUES ($1)", [owner]);
      const canonical = await captureWorkspace(createRepoContext(source.db));
      const workspaces = workspaceService(app, storage);
      const sync = syncService(app, storage);
      const receipt = await workspaces.publish(owner, canonical);
      const job = {
        id: "autoEmailFetch",
        lastRunAt: 456,
        lastRunLocalDate: "2026-01-15",
        lastResult: "ok" as const,
      };
      const legacy = validateWorkspace({
        ...canonical,
        backup: {
          ...canonical.backup,
          settings: {
            ...canonical.backup.settings,
            amountsHidden: true,
            autoBackupEnabled: true,
            updatedAt: 123,
          },
        },
        jobRuns: [job],
      });
      const legacyDigest = digest(sortedStringify(legacy));
      await operator.query(
        "UPDATE panam.migration_runs SET payload_sha256=decode($1,'hex') WHERE owner_id=$2",
        [legacyDigest, owner],
      );
      await operator.query(
        "UPDATE panam.settings SET amounts_hidden=true,auto_backup_enabled=true,updated_at_ms=123 WHERE owner_id=$1",
        [owner],
      );
      await operator.query(
        "INSERT INTO panam.job_runs(owner_id,id,last_run_at_ms,last_run_local_date,last_result) VALUES($1,$2,$3,$4,$5)",
        [owner, job.id, job.lastRunAt, job.lastRunLocalDate, job.lastResult],
      );
      const snapshot = await workspaces.download(owner);
      expect(snapshot.initialDigest).toBe(legacyDigest);
      expect(snapshot.digest).toBe(receipt.digest);
      expect(snapshot.workspace.jobRuns).toEqual([]);
      expect(snapshot.workspace.backup.settings).toMatchObject({
        amountsHidden: false,
        autoBackupEnabled: false,
        updatedAt: 0,
      });
      const command = {
        version: 1,
        id: crypto.randomUUID(),
        base: snapshot.checkpoint,
        changes: [{ store: "jobRuns", id: job.id, row: null }],
      };
      const send = () =>
        sync.push(
          owner,
          new Request("http://localhost/api/sync/push", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(command),
          }),
        );
      const result = { acknowledged: { epoch: receipt.id, revision: 1 } };
      expect(await send()).toEqual(result);
      expect(await send()).toEqual(result);
      const pull = new URL("http://localhost/api/sync/pull?epoch=" + receipt.id + "&after=0");
      expect(await sync.pull(owner, pull)).toEqual({
        epoch: receipt.id,
        commits: [{ revision: 1, changes: [] }],
        more: false,
      });
      expect(
        (
          await operator.query("SELECT last_run_at_ms FROM panam.job_runs WHERE owner_id=$1", [
            owner,
          ])
        ).rows,
      ).toEqual([{ last_run_at_ms: "456" }]);
    } finally {
      storage.client.destroy();
      await Promise.all([source.destroy(), operator.end(), app.end()]);
    }
  },
);

describe.skipIf(!enabled)("B2.1 with synthetic data on isolated Neon", () => {
  it("round-trips every portable store and survives interruption without publishing partial data", async () => {
    if (
      !process.env.AWS_ENDPOINT_URL_S3?.startsWith("https://br-icy-star-biwr5ffz.storage.") ||
      !process.env.PANAM_DATABASE_URL?.includes("/panam_b1_dev?")
    ) {
      throw new Error("Use the isolated B2.1 fixture environment.");
    }
    const env = backendEnvironment({
      ...process.env,
      PANAM_PRIVATE_BUCKET: "panam-private",
      APP_ORIGIN: "https://panam-b21.invalid",
      BETTER_AUTH_URL: "https://panam-b21.invalid",
    });
    const api = createApi(env);
    const source = await createTestDatabase();
    let destination: PanamDatabase | undefined;
    function call(path: string, method: string, cookie = "", body?: string, ownerId?: string) {
      return api.fetch(
        new Request(env.APP_ORIGIN + path, {
          method,
          headers: {
            origin: env.APP_ORIGIN,
            cookie,
            ...(body ? { "Content-Type": "application/json" } : {}),
            ...(ownerId ? { "X-Panam-Workspace-Owner": ownerId } : {}),
          },
          ...(body ? { body } : {}),
        }),
      );
    }
    async function guest() {
      const signIn = await call("/api/auth/sign-in/anonymous", "POST");
      expect(signIn.status).toBe(204);
      const cookie = signIn.headers
        .getSetCookie()
        .find((value) => value.includes("session_token="))!
        .split(";")[0]!;
      const session = await call("/api/session", "GET", cookie);
      expect(session.status).toBe(200);
      return { cookie, ownerId: ((await session.json()) as { ownerId: string }).ownerId };
    }
    try {
      expect((await importV1Backup(source.db, loadFixture("backup-v1-full.json"))).ok).toBe(true);
      const account = (await source.db.accounts.toArray())[0]!;
      await source.db.accounts.update(account.id, { logoImage: image, cardArtwork: image });
      await source.db.settings.update("app", {
        salaryDay: 15,
        upiLogos: { "Synthetic UPI": image },
        dashboardSectionOrder: ["recentTransactions"],
      });
      const transactions = await source.db.transactions.toArray();
      await source.db.transactions.update(transactions[0]!.id, {
        additionalPaymentMethods: [
          {
            method: "upi",
            detail: "fixture",
            amountMinor: 123,
            upiApp: "Synthetic UPI",
            accountId: account.id,
          },
        ],
      });
      await source.db.transactions.update(transactions[1]!.id, { additionalPaymentMethods: [] });
      await source.db.importBatches.add({
        id: "batch-test",
        kind: "statement",
        status: "review",
        createdAt: 123,
        sourceLabel: "Synthetic statement",
      });
      await source.db.importCandidates.bulkAdd([
        {
          id: "review-test",
          batchId: "batch-test",
          kind: "statementLine",
          status: "pending",
          fingerprint: "synthetic-fingerprint",
          createdAt: 124,
          payload: { amount: 101, nullable: null, tags: ["a", "b"] },
        },
        {
          id: "review-null",
          batchId: "batch-test",
          kind: "statementLine",
          status: "rejected",
          fingerprint: "synthetic-null",
          createdAt: 125,
          payload: null,
        },
      ]);
      await source.db.jobRuns.add({
        id: "autopay",
        lastRunAt: 901,
        lastRunLocalDate: "2026-03-22",
        lastResult: "ok",
      });
      await source.db.syncLog.add({
        id: "legacy",
        entity: "accounts",
        entityId: account.id,
        op: "upsert",
        at: 123,
        deviceId: "fixture",
      });
      await source.db.meta.put({ key: "local-marker", value: "stays here" });

      const snapshot = await captureWorkspace(createRepoContext(source.db));
      for (const rows of Object.entries(snapshot.backup)
        .filter(([key]) => key !== "settings")
        .map(([, rows]) => rows)) {
        expect(rows).toEqual(expect.arrayContaining([expect.any(Object)]));
      }
      const expected = workspaceReport(snapshot);
      const body = workspaceText(snapshot);
      const owner = await guest();
      const other = await guest();
      expect((await call("/api/workspace", "POST", owner.cookie, body, other.ownerId)).status).toBe(
        409,
      );
      const interrupted = vi.spyOn(S3Client.prototype, "send").mockImplementationOnce(() => {
        throw new Error("Synthetic interruption after SQL ledger inserts.");
      });
      const failed = await call("/api/workspace", "POST", owner.cookie, body, owner.ownerId);
      interrupted.mockRestore();
      expect(failed.status).toBe(503);
      expect((await call("/api/workspace", "GET", owner.cookie)).status).toBe(404);

      const commits = await Promise.all([
        call("/api/workspace", "POST", owner.cookie, body, owner.ownerId),
        call("/api/workspace", "POST", owner.cookie, body, owner.ownerId),
      ]);
      for (const response of commits) {
        if (!response.ok)
          throw new Error(`Synthetic publication returned HTTP ${response.status}.`);
      }
      const receipts = await Promise.all(commits.map((response) => response.json()));
      expect(receipts[0]).toEqual(receipts[1]);
      expect((await call("/api/workspace", "GET", other.cookie)).status).toBe(404);
      expect((await call("/api/workspace", "GET")).status).toBe(401);
      const changed = {
        ...snapshot,
        backup: { ...snapshot.backup, settings: { ...snapshot.backup.settings, salaryDay: 8 } },
      };
      expect(
        (await call("/api/workspace", "POST", owner.cookie, workspaceText(changed), owner.ownerId))
          .status,
      ).toBe(409);

      const downloaded = await call("/api/workspace", "GET", owner.cookie);
      expect(downloaded.status).toBe(200);
      const record = (await downloaded.json()) as {
        workspace: unknown;
        digest: string;
        ownerId: string;
      };
      expect(record.ownerId).toBe(owner.ownerId);
      const parsed = validateWorkspace(record.workspace);
      expect(workspaceText(parsed)).toBe(body);
      expect(record.digest).toBe(createHash("sha256").update(body).digest("hex"));
      expect(workspaceReport(parsed)).toEqual(expected);

      await hydrateWorkspace(owner.ownerId, parsed, record.digest);
      destination = new PanamDatabase(cloudWorkspaceName(owner.ownerId));
      expect(workspaceText(await captureWorkspace(createRepoContext(destination)))).toBe(body);
      expect(
        diffRows("events", await source.db.events.toArray(), await destination.events.toArray(), {
          ignore: V1_ROUND_TRIP_IGNORES.events ?? new Set<string>(),
          keyOf: eventKey,
        }),
      ).toEqual([]);
      expect(await source.db.meta.get("local-marker")).toBeDefined();
      expect(await destination.meta.get("local-marker")).toBeUndefined();
      await destination.accounts.update(account.id, { name: "Local edit survives retry" });
      await hydrateWorkspace(owner.ownerId, parsed, record.digest);
      expect((await destination.accounts.get(account.id))?.name).toBe("Local edit survives retry");
      expect(workspaceText(await captureWorkspace(createRepoContext(source.db)))).toBe(body);
    } finally {
      vi.restoreAllMocks();
      if (destination) {
        destination.close();
        await deleteDatabase(destination.name);
      }
      await source.destroy();
      await api.close();
    }
  }, 60_000);
});
