"use client";

import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { ContextPanel } from "@/components/ui/context-panel";
import type { RepoContext } from "@/data/repositories/run";
import {
  applyWorkspaceReview,
  reviewWorkspaceChanges,
  type ReviewChoice,
  type SyncReview,
} from "@/data/repositories/sync-review";

function recordText(row: unknown) {
  if (!row) return "Deleted or absent";
  return JSON.stringify(
    row,
    (_key, value: unknown) =>
      typeof value === "string" && value.startsWith("data:image/") ? "[Image]" : value,
    2,
  );
}

export function CloudSyncReview({
  ctx,
  owner,
  close,
  syncNow,
}: {
  ctx: RepoContext;
  owner: string;
  close: () => void;
  syncNow: () => void;
}) {
  const [review, setReview] = useState<SyncReview | null>(null);
  const [choices, setChoices] = useState<Record<string, ReviewChoice>>({});
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let current = true;
    void reviewWorkspaceChanges(ctx, owner)
      .then((value) => {
        if (current) setReview(value);
      })
      .catch((error: unknown) => {
        if (current)
          setError(error instanceof Error ? error.message : "Review could not be opened.");
      });
    return () => {
      current = false;
    };
  }, [ctx, owner, attempt]);

  async function save() {
    if (!review) return;
    setBusy(true);
    setError("");
    try {
      await applyWorkspaceReview(ctx, owner, review, choices);
      close();
      syncNow();
    } catch (error) {
      setError(error instanceof Error ? error.message : "The changes could not be resolved.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <ContextPanel title="Review sync conflicts" onClose={close}>
      <div className="space-y-4 whitespace-normal">
        {!review && !error && <p role="status">Loading cloud values…</p>}
        {review?.groups
          .filter((group) => group.requiresChoice)
          .map((group) => (
            <fieldset key={group.id} className="space-y-3 rounded-md border p-3" disabled={busy}>
              <legend className="px-1 text-sm font-medium">
                {group.items.length === 1
                  ? "Pending operation"
                  : `${group.items.length} linked operations`}
              </legend>
              {group.reason && <p className="text-sm text-muted-foreground">{group.reason}</p>}
              {group.differences.map(({ local, cloud }) => (
                <details key={JSON.stringify([local.store, local.id])} className="text-sm">
                  <summary>
                    {local.store} · {String(local.row?.name ?? cloud?.name ?? local.id)}
                  </summary>
                  <div className="mt-2 grid gap-3 sm:grid-cols-2">
                    <div>
                      <p>Local</p>
                      <pre className="overflow-auto text-xs break-all whitespace-pre-wrap">
                        {recordText(local.row)}
                      </pre>
                    </div>
                    <div>
                      <p>Cloud</p>
                      <pre className="overflow-auto text-xs break-all whitespace-pre-wrap">
                        {recordText(cloud)}
                      </pre>
                    </div>
                  </div>
                </details>
              ))}
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  aria-pressed={choices[group.id] === "cloud"}
                  variant={choices[group.id] === "cloud" ? "default" : "outline"}
                  onClick={() => setChoices({ ...choices, [group.id]: "cloud" })}
                >
                  Keep cloud version
                </Button>
                <Button
                  size="sm"
                  aria-pressed={choices[group.id] === "reapply"}
                  disabled={Boolean(group.reason)}
                  variant={choices[group.id] === "reapply" ? "default" : "outline"}
                  onClick={() => setChoices({ ...choices, [group.id]: "reapply" })}
                >
                  Reapply local change
                </Button>
              </div>
            </fieldset>
          ))}
        {review && (
          <>
            <p className="text-sm text-muted-foreground">
              Linked operations stay together. Pending operations without a choice stay available
              for review. Keeping the cloud version archives your local operation.
            </p>
            <Button
              disabled={busy || (review.legacy && !Object.keys(choices).length)}
              onClick={() => void save()}
            >
              {Object.keys(choices).length ? "Apply choices and sync" : "Sync independent changes"}
            </Button>
          </>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        {error && (
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => {
              setReview(null);
              setChoices({});
              setError("");
              setAttempt((number) => number + 1);
            }}
          >
            Reload cloud values
          </Button>
        )}
      </div>
    </ContextPanel>
  );
}
