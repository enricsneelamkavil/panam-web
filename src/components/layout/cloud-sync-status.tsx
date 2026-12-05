"use client";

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
  if (!sync) return null;
  return (
    <div className="flex items-center gap-1 whitespace-nowrap">
      <span role="status" className="text-xs text-muted-foreground">
        {label[sync.status]}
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
    </div>
  );
}
