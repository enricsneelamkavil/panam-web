"use client";

import { useState, useEffect } from "react";
import { z } from "zod";

import { Button } from "@/components/ui/button";
import {
  captureWorkspace,
  isDownloadedWorkspace,
  hydrateWorkspace,
} from "@/data/repositories/cloud-workspace";
import { downloadedWorkspaceSelected } from "@/data/repositories/local-workspace";
import { validateWorkspace, workspaceReport, workspaceText } from "@/data/cloud/workspace";
import {
  MIGRATION_CHUNK_BYTES,
  MIGRATION_MAX_BYTES,
  migrationProgress,
  sha256,
} from "@/data/cloud/migration";
import { checkpointSchema } from "@/data/cloud/sync";
import { readCloudSession } from "@/lib/cloud-session";
import { useAppInit } from "@/state/app-init";
import { useCloudSession } from "@/state/cloud-workspace";

const receipt = z.object({ id: z.uuid(), digest: z.string().regex(/^[0-9a-f]{64}$/) });
const statusSchema = z.object({ ownerId: z.uuid(), committed: receipt.nullable() });

async function api(path: string, init?: RequestInit) {
  const response = await fetch(path, { cache: "no-store", credentials: "same-origin", ...init });
  const value: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const parsed = z.object({ error: z.string() }).safeParse(value);
    throw new Error(
      parsed.success ? parsed.data.error : "The workspace request failed. Try again.",
    );
  }
  return value;
}

export function CloudWorkspacePanel() {
  const app = useAppInit();
  const session = useCloudSession();
  const ownerId = session?.ownerId ?? "";
  const ctx = app.repoContext;
  const [pending, setPending] = useState<string | null>(null);
  const [status, setStatus] = useState<z.infer<typeof statusSchema> | null>(null);
  const [preview, setPreview] = useState<{ body: string; counts: Record<string, number> } | null>(
    null,
  );
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const downloaded = ctx && isDownloadedWorkspace(ctx, ownerId);

  useEffect(() => {
    if (!ownerId) return;
    let live = true;
    void api("/api/workspace/status")
      .then((value) => {
        const current = statusSchema.parse(value);
        if (live && current.ownerId === ownerId) setStatus(current);
      })
      .catch(() => {
        /* The manual actions show errors and remain retryable. */
      });
    return () => {
      live = false;
    };
  }, [ownerId]);

  async function run(label: string, action: () => Promise<void>) {
    setPending(label);
    setError("");
    setMessage("");
    try {
      await action();
    } catch (error) {
      setError(
        error instanceof Error ? error.message : "Could not complete the workspace operation.",
      );
    } finally {
      setPending(null);
    }
  }

  async function openCopy(useCloud: boolean) {
    if ((await readCloudSession())?.ownerId !== ownerId)
      throw new Error("The signed-in workspace changed.");
    await downloadedWorkspaceSelected(ownerId, useCloud);
    window.location.reload();
  }

  if (!ctx || !session) return null;
  const busy = pending !== null || app.restoring;
  return (
    <section className="admin-section space-y-4">
      <h2 className="font-semibold">Cloud workspace</h2>
      <p className="text-sm text-muted-foreground">
        Copy a test workspace to the cloud once, or open a separate local copy of the cloud
        workspace.
      </p>
      <div className="flex flex-wrap gap-2">
        {!downloaded && !status?.committed && (
          <Button
            disabled={busy}
            onClick={() => {
              setPreview(null);
              void run("Validating local workspace…", async () => {
                const snapshot = await captureWorkspace(ctx);
                const body = workspaceText(snapshot);
                if (new TextEncoder().encode(body).byteLength > MIGRATION_MAX_BYTES) {
                  throw new Error("This workspace exceeds the 24 MiB staged migration limit.");
                }
                setPreview({ body, counts: workspaceReport(snapshot).counts });
              });
            }}
          >
            Preview migration
          </Button>
        )}
        {!downloaded && (
          <Button
            variant="outline"
            disabled={busy}
            onClick={() =>
              void run("Downloading and verifying workspace…", async () => {
                const value = z
                  .object({
                    ownerId: z.uuid(),
                    id: z.uuid(),
                    digest: receipt.shape.digest,
                    workspace: z.unknown(),
                    checkpoint: checkpointSchema,
                  })
                  .parse(await api("/api/workspace"));
                if (value.ownerId !== ownerId) throw new Error("The signed-in workspace changed.");
                const workspace = validateWorkspace(value.workspace);
                const hash = await crypto.subtle.digest(
                  "SHA-256",
                  new TextEncoder().encode(workspaceText(workspace)),
                );
                if (
                  Array.from(new Uint8Array(hash), (byte) =>
                    byte.toString(16).padStart(2, "0"),
                  ).join("") !== value.digest
                ) {
                  throw new Error("The downloaded workspace checksum did not match.");
                }
                if ((await readCloudSession())?.ownerId !== ownerId)
                  throw new Error("The signed-in workspace changed.");
                await hydrateWorkspace(ownerId, workspace, value.digest, value.checkpoint);
                await openCopy(true);
              })
            }
          >
            Open cloud copy
          </Button>
        )}
        {downloaded && (
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => void run("Opening original workspace…", () => openCopy(false))}
          >
            Return to original workspace
          </Button>
        )}
      </div>
      {preview && (
        <div className="space-y-3">
          <p className="text-sm">
            Validation passed for record fields and relationships. Confirm that this workspace
            contains only synthetic data before uploading.
          </p>
          <dl className="grid grid-cols-2 gap-x-4 text-sm">
            {Object.entries(preview.counts).map(([name, count]) => (
              <div key={name} className="flex justify-between gap-2">
                <dt>{name.replace(/([a-z])([A-Z])/g, "$1 $2")}</dt>
                <dd>{count}</dd>
              </div>
            ))}
          </dl>
          <p className="text-sm text-muted-foreground">
            Device secrets and internal storage metadata stay on this device. Events are rebuilt
            from the downloaded records.
          </p>
          <div className="flex gap-2">
            <Button
              disabled={busy}
              onClick={() =>
                void run("Uploading and reconciling workspace…", async () => {
                  if (workspaceText(await captureWorkspace(ctx)) !== preview.body) {
                    setPreview(null);
                    throw new Error(
                      "Local records changed. Review a new preview before uploading.",
                    );
                  }
                  const bytes = new TextEncoder().encode(preview.body);
                  const digest = await sha256(bytes);
                  const endpoint = "/api/workspace/migration";
                  const headers = { "X-Panam-Workspace-Owner": ownerId };
                  const committed = receipt.extend({ reconciled: z.literal(true) });
                  const stage = migrationProgress.extend({ committed: committed.optional() }).parse(
                    await api(endpoint + "/start", {
                      method: "POST",
                      headers: { ...headers, "Content-Type": "application/json" },
                      body: JSON.stringify({ digest, bytes: bytes.length }),
                    }),
                  );
                  const received = new Set(stage.received);
                  for (
                    let offset = 0;
                    !stage.committed && offset < bytes.length;
                    offset += MIGRATION_CHUNK_BYTES
                  ) {
                    const ordinal = offset / MIGRATION_CHUNK_BYTES;
                    if (received.has(ordinal)) continue;
                    setPending(
                      `Uploading chunk ${ordinal + 1} of ${Math.ceil(bytes.length / MIGRATION_CHUNK_BYTES)}…`,
                    );
                    const body = bytes.slice(offset, offset + MIGRATION_CHUNK_BYTES);
                    await api(`${endpoint}/${digest}/chunks/${ordinal}`, {
                      method: "POST",
                      body,
                      headers: { ...headers, "X-Panam-Chunk-SHA256": await sha256(body) },
                    });
                  }
                  setPending("Reconciling workspace…");
                  const result =
                    stage.committed ??
                    committed.parse(
                      await api(`${endpoint}/${digest}/publish`, { method: "POST", headers }),
                    );
                  setStatus({ ownerId, committed: result });
                  setPreview(null);
                  setMessage(
                    "Cloud workspace saved and reconciled. Your original local workspace is unchanged.",
                  );
                })
              }
            >
              Upload synthetic workspace
            </Button>
            <Button variant="outline" disabled={busy} onClick={() => setPreview(null)}>
              Cancel
            </Button>
          </div>
        </div>
      )}
      {pending && <p role="status">{pending}</p>}
      {message && <p role="status">{message}</p>}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
    </section>
  );
}
