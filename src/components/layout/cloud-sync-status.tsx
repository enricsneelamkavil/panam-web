"use client";

import { useState } from "react";

import { CloudSyncReview } from "./cloud-sync-review";
import { Button } from "@/components/ui/button";
import { useWorkspaceSync } from "@/state/use-workspace-sync";

const label = {
  pending: "Changes pending",
  synced: "Synced",
  conflict: "Sync conflict",
  offline: "Offline",
  syncing: "Syncing…",
  retry: "Sync unavailable",
  blocked: "Sync paused",
  session: "Sign in to sync",
};

export function CloudSyncStatus() {
  const sync = useWorkspaceSync();
  const [reviewOpen, setReviewOpen] = useState(false);
  if (!sync) return null;
  return (
    <div className="flex items-center gap-1 whitespace-nowrap">
      <span role="status" className="text-xs text-muted-foreground">
        {sync.review ? "Sync conflict" : label[sync.status]}
      </span>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        disabled={sync.status === "syncing"}
        onClick={sync.syncNow}
      >
        Sync now
      </Button>
      {sync.review && (
        <Button size="sm" variant="outline" onClick={() => setReviewOpen(true)}>
          Review
        </Button>
      )}
      {reviewOpen && sync.review && (
        <CloudSyncReview
          ctx={sync.ctx}
          owner={sync.owner}
          close={() => setReviewOpen(false)}
          syncNow={sync.syncNow}
        />
      )}
    </div>
  );
}
