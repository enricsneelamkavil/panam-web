"use client";

import Link from "next/link";
import { useState, useEffect, useRef } from "react";

import { Button } from "@/components/ui/button";
import type { WorkspaceReceipt } from "@/data/cloud/migration";
import {
  isDownloadedWorkspace,
  inspectLocalMigrationSource,
  verifyWorkspaceSession,
  WorkspaceSessionChanged,
  type WorkspaceAccess,
} from "@/data/repositories/cloud-workspace";
import { downloadedWorkspaceSelected } from "@/data/repositories/local-workspace";
import {
  canOfferLocalMigration,
  installWorkspaceReceipt,
  publishReviewedWorkspace,
  readWorkspaceReceipt,
  reviewLocalMigration,
} from "@/data/repositories/local-workspace-migration";
import { formatPaise } from "@/domain/money";
import { cloudSignOutEvent, type CloudSession } from "@/lib/cloud-session";
import { useAppInit } from "@/state/app-init";
import { cloudSessionInvalidEvent, useCloudSession } from "@/state/cloud-workspace";

function accessFor(session: CloudSession, { signal }: AbortController): WorkspaceAccess {
  return {
    signal,
    check() {
      signal.throwIfAborted();
      if (session.expiresAt !== undefined && session.expiresAt <= Date.now())
        throw new WorkspaceSessionChanged(true);
    },
  };
}

export function CloudMigrationOffer({ show }: { show: boolean }) {
  const { repoContext, restoring } = useAppInit();
  const session = useCloudSession();
  const [eligibleOwner, setEligibleOwner] = useState<string | null>(null);
  const [dismissedOwner, setDismissedOwner] = useState<string | null>(null);

  useEffect(() => {
    if (!show || !repoContext || !session || restoring || dismissedOwner === session.ownerId)
      return;
    const controller = new AbortController();
    const access = accessFor(session, controller);
    void canOfferLocalMigration(repoContext, session.ownerId, access)
      .then((eligible) => {
        access.check();
        setEligibleOwner(eligible ? session.ownerId : null);
      })
      .catch(() => {
        if (!controller.signal.aborted) setEligibleOwner(null);
      });
    return () => controller.abort();
  }, [show, repoContext, restoring, session, dismissedOwner]);

  if (
    !show ||
    !session ||
    restoring ||
    eligibleOwner !== session.ownerId ||
    dismissedOwner === session.ownerId ||
    !repoContext ||
    isDownloadedWorkspace(repoContext, session.ownerId)
  )
    return null;
  return (
    <aside aria-label="Cloud migration" className="mb-4 space-y-2 rounded-md border bg-muted p-3">
      <p className="text-sm">
        This device has local financial records you can copy to your cloud workspace.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button asChild size="sm" onClick={() => setDismissedOwner(session.ownerId)}>
          <Link href="/backup/#cloud-workspace">Review migration</Link>
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setDismissedOwner(session.ownerId)}>
          Keep using this device
        </Button>
      </div>
    </aside>
  );
}

type Preview = Awaited<ReturnType<typeof reviewLocalMigration>>;
type Status = {
  ownerId: string;
  committed: WorkspaceReceipt | null;
  source: Awaited<ReturnType<typeof inspectLocalMigrationSource>>;
};

export function CloudWorkspacePanel() {
  const { repoContext: ctx, restoring } = useAppInit();
  const session = useCloudSession();
  const ownerId = session?.ownerId ?? "";
  const downloaded = ctx && isDownloadedWorkspace(ctx, ownerId);
  const [pending, setPending] = useState<{ label: string; cancellable: boolean } | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const [statusError, setStatusError] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const operation = useRef<AbortController | null>(null);

  useEffect(() => {
    function cancelOperation() {
      operation.current?.abort();
    }
    function onSignOut(event: StorageEvent) {
      if (event.key === cloudSignOutEvent) cancelOperation();
    }
    window.addEventListener("storage", onSignOut);
    window.addEventListener(cloudSessionInvalidEvent, cancelOperation);
    window.addEventListener("pagehide", cancelOperation);
    return () => {
      cancelOperation();
      window.removeEventListener("storage", onSignOut);
      window.removeEventListener(cloudSessionInvalidEvent, cancelOperation);
      window.removeEventListener("pagehide", cancelOperation);
    };
  }, [ownerId, ctx]);

  useEffect(() => {
    if (!session || !ctx || downloaded) return;
    const controller = new AbortController();
    const access = accessFor(session, controller);
    void Promise.all([
      readWorkspaceReceipt(session.ownerId, access),
      inspectLocalMigrationSource(ctx),
    ])
      .then(([committed, source]) => {
        access.check();
        setStatus({ ownerId: session.ownerId, committed, source });
        setStatusError(false);
      })
      .catch(() => {
        if (!controller.signal.aborted) setStatusError(true);
      });
    return () => controller.abort();
  }, [session, ctx, downloaded, refresh]);

  async function run(
    label: string,
    action: (access: WorkspaceAccess) => Promise<void>,
    cancellable = false,
  ) {
    if (!session || operation.current) return;
    const controller = new AbortController();
    operation.current = controller;
    const access = accessFor(session, controller);
    setPending({ label, cancellable });
    setError("");
    setMessage("");
    try {
      await action(access);
    } catch (error) {
      if (!controller.signal.aborted) {
        setError(
          error instanceof Error ? error.message : "Could not complete the workspace operation.",
        );
        setRefresh((value) => value + 1);
      }
    } finally {
      if (operation.current === controller) {
        operation.current = null;
        setPending(null);
      }
    }
  }

  async function openCopy(useCloud: boolean, access: WorkspaceAccess) {
    if (useCloud) {
      const receipt = await readWorkspaceReceipt(ownerId, access);
      if (!receipt) throw new Error("No cloud workspace has been migrated.");
      await installWorkspaceReceipt(ownerId, receipt, access);
    }
    await verifyWorkspaceSession(ownerId, access);
    await downloadedWorkspaceSelected(ownerId, useCloud, access);
    access.check();
    window.location.reload();
  }

  function cancelMigration() {
    operation.current?.abort();
    setPreview(null);
    setError("");
    setMessage("Migration canceled. Your original workspace is still on this device.");
  }

  if (!ctx || !session) return null;
  const busy = !!pending || restoring;
  const current = status?.ownerId === ownerId ? status : null;
  const report = preview?.report;
  return (
    <section id="cloud-workspace" className="admin-section space-y-4">
      <h2 className="font-semibold">Cloud workspace</h2>
      <p className="text-sm text-muted-foreground">
        Your original workspace and the cloud copy are stored separately.
      </p>
      {current?.committed && !preview && !message && (
        <p className="text-sm">This account already has a cloud workspace.</p>
      )}
      {current?.source === "pending" && !current.committed && (
        <p className="text-sm">
          Resolve pending sync changes or conflicts before migrating this workspace.
        </p>
      )}
      {statusError && !downloaded && (
        <div className="flex flex-wrap items-center gap-2">
          <p role="alert" className="text-sm">
            Could not check cloud workspace availability.
          </p>
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => setRefresh((value) => value + 1)}
          >
            Check again
          </Button>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {!downloaded &&
          !preview &&
          !statusError &&
          current?.source === "records" &&
          !current.committed && (
            <Button
              disabled={busy}
              onClick={() =>
                void run("Checking local records…", async (access) => {
                  const result = await reviewLocalMigration(ctx, ownerId, access);
                  access.check();
                  setPreview(result);
                })
              }
            >
              Review migration
            </Button>
          )}
        {!downloaded && current?.committed && !preview && (
          <Button
            variant="outline"
            disabled={busy}
            onClick={() =>
              void run("Verifying cloud workspace…", (access) => openCopy(true, access))
            }
          >
            Open cloud copy
          </Button>
        )}
        {downloaded && (
          <Button
            variant="outline"
            disabled={busy}
            onClick={() =>
              void run("Opening original workspace…", (access) => openCopy(false, access))
            }
          >
            Return to original workspace
          </Button>
        )}
      </div>
      {preview && report && (
        <div className="space-y-3">
          <h3 className="font-medium">Review local workspace</h3>
          <p className="text-sm">
            Confirming will transfer these financial records and portable settings to your signed-in
            cloud workspace. Your original data will remain on this device.
          </p>
          <dl className="grid gap-x-4 text-sm sm:grid-cols-2">
            <div className="flex justify-between gap-2">
              <dt>Net worth</dt>
              <dd>{formatPaise(report.netWorth.netWorthMinor)}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt>Credit card due</dt>
              <dd>{formatPaise(report.cardDue)}</dd>
            </div>
            {Object.entries(report.counts)
              .filter(([, count]) => count > 0)
              .map(([name, count]) => (
                <div key={name} className="flex justify-between gap-2">
                  <dt className="capitalize">{name.replace(/([a-z])([A-Z])/g, "$1 $2")}</dt>
                  <dd>{count}</dd>
                </div>
              ))}
          </dl>
          <p className="text-sm text-muted-foreground">
            Device credentials, device binding and sync metadata stay on this device. Events are
            rebuilt from the copied records.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              disabled={busy}
              onClick={() =>
                void run(
                  "Rechecking migration…",
                  async (access) => {
                    const committed = await publishReviewedWorkspace(
                      ctx,
                      ownerId,
                      preview.body,
                      access,
                      (label, cancellable) => {
                        access.check();
                        setPending({ label, cancellable });
                      },
                    );
                    access.check();
                    setStatus({ ownerId, committed, source: "records" });
                    setStatusError(false);
                    setPreview(null);
                    setMessage(
                      "Cloud workspace saved and verified. Your original local workspace is unchanged.",
                    );
                  },
                  true,
                )
              }
            >
              Confirm migration
            </Button>
            <Button
              variant="outline"
              disabled={busy && !pending?.cancellable}
              onClick={cancelMigration}
            >
              Cancel
            </Button>
          </div>
        </div>
      )}
      {pending && <p role="status">{pending.label}</p>}
      {message && <p role="status">{message}</p>}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
    </section>
  );
}
