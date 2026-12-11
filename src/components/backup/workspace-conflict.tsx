import { Button } from "@/components/ui/button";
import type { WorkspaceConflictReview } from "@/data/repositories/workspace-conflict";
import { WorkspaceSummary } from "./workspace-summary";

export function WorkspaceConflict({
  review,
  pending,
  error,
  stale,
  onSelect,
  onExport,
  onCancel,
  onRefresh,
}: {
  review: WorkspaceConflictReview;
  pending: string | null;
  error: string | null;
  stale: boolean;
  onSelect: (useCloud: boolean) => void;
  onExport: () => void;
  onCancel: () => void;
  onRefresh: () => void;
}) {
  return (
    <main className="mx-auto grid min-h-dvh w-full max-w-4xl content-center gap-4 px-6 py-8">
      <h1 className="text-xl font-semibold">Choose a workspace</h1>
      <p className="text-sm text-muted-foreground">
        You’re reviewing two separate workspaces. Choose which financial history to open. Both
        workspaces will be kept.
      </p>
      {review.local.legacyOwner === undefined && (
        <p className="text-sm text-muted-foreground">
          Choosing either workspace links the original on this device to your current sign-in.
        </p>
      )}
      <div className="grid gap-4 md:grid-cols-2">
        <section aria-label="Original local workspace" className="admin-section space-y-3">
          <h2 className="font-semibold">Original local workspace</h2>
          <WorkspaceSummary report={review.local.report} />
        </section>
        <section aria-label="Cloud workspace" className="admin-section space-y-3">
          <h2 className="font-semibold">Cloud workspace</h2>
          <p className="text-sm text-muted-foreground">Verified records from your cloud account.</p>
          <WorkspaceSummary report={review.cloud.report} />
        </section>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button disabled={!!pending || stale} onClick={() => onSelect(true)}>
          Continue with cloud workspace
        </Button>
        <Button variant="outline" disabled={!!pending || stale} onClick={() => onSelect(false)}>
          Review original local workspace
        </Button>
        <Button variant="outline" disabled={!!pending || stale} onClick={onExport}>
          Export original local workspace
        </Button>
        <Button variant="ghost" disabled={!!pending} onClick={onCancel}>
          Cancel
        </Button>
      </div>
      {pending && <p role="status">{pending}</p>}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      {stale && (
        <div>
          <Button variant="outline" onClick={onRefresh}>
            Refresh workspace summaries
          </Button>
        </div>
      )}
    </main>
  );
}
