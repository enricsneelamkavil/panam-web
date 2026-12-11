"use client";

import { useEffect, useRef, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";

import { isDownloadedWorkspace } from "@/data/repositories/cloud-workspace";
import {
  syncQueueStatus,
  syncWorkspace,
  type SyncResult,
} from "@/data/repositories/workspace-sync";
import { cloudAccessLock } from "@/lib/cloud-session";
import { useAppInit } from "@/state/app-init";
import { cloudSessionInvalidEvent, useCloudSession } from "@/state/cloud-workspace";

export const workspaceSyncRequestedEvent = "panam:workspace-sync-requested";

export function useWorkspaceSync() {
  const session = useCloudSession();
  const { repoContext, status: ready } = useAppInit();
  const owner = session?.ownerId;
  const ctx =
    ready === "ready" && owner && repoContext && isDownloadedWorkspace(repoContext, owner)
      ? repoContext
      : null;
  const queue = useLiveQuery(
    () => (ctx ? syncQueueStatus(ctx) : Promise.resolve({ order: 0, review: false })),
    [ctx],
  );
  const order = queue?.order;
  const [status, setStatus] = useState<SyncResult | "offline" | "syncing" | "retry">("pending");
  const scheduleRef = useRef<(delay: number) => void>(() => {});

  useEffect(() => {
    if (!ctx || !owner) return;
    const workspace = { ctx, owner };
    const lifetime = new AbortController();
    let timer: number | undefined;
    let busy = false;
    let rerun = false;
    let backoff = 2_000;

    function schedule(delay: number) {
      if (lifetime.signal.aborted) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void sync(), delay);
    }

    async function sync() {
      if (lifetime.signal.aborted || cloudAccessLock() || document.visibilityState !== "visible")
        return;
      if (!navigator.onLine) {
        setStatus("offline");
        return;
      }
      if (busy) {
        rerun = true;
        return;
      }
      busy = true;
      setStatus("syncing");
      try {
        const result = await syncWorkspace(workspace.ctx, workspace.owner, lifetime.signal);
        if (lifetime.signal.aborted) return;
        setStatus(result);
        if (result === "session") window.dispatchEvent(new Event(cloudSessionInvalidEvent));
        backoff = 2_000;
        if (result === "pending") schedule(250);
        if (result === "synced") schedule(6 * 60_000);
      } catch {
        if (lifetime.signal.aborted) return;
        setStatus(navigator.onLine ? "retry" : "offline");
        schedule(backoff);
        backoff = Math.min(backoff * 2, 6 * 60_000);
      } finally {
        busy = false;
        if (rerun) {
          rerun = false;
          schedule(300);
        }
      }
    }

    function resume() {
      schedule(300);
    }
    function offline() {
      setStatus("offline");
    }
    scheduleRef.current = schedule;
    resume();
    window.addEventListener("online", resume);
    window.addEventListener(workspaceSyncRequestedEvent, resume);
    window.addEventListener("offline", offline);
    document.addEventListener("visibilitychange", resume);
    return () => {
      lifetime.abort();
      window.clearTimeout(timer);
      window.removeEventListener("online", resume);
      window.removeEventListener(workspaceSyncRequestedEvent, resume);
      window.removeEventListener("offline", offline);
      document.removeEventListener("visibilitychange", resume);
      scheduleRef.current = () => {};
    };
  }, [ctx, owner]);

  useEffect(() => {
    if (order) scheduleRef.current(300);
  }, [order, ctx]);

  return ctx && owner
    ? { status, review: queue?.review ?? false, ctx, owner, syncNow: () => scheduleRef.current(0) }
    : null;
}
