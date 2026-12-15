"use client";

import { useCallback, useEffect, useState } from "react";
import { z } from "zod";

import { secretsService } from "@/data/secrets/aes";
import { useRepoContext } from "@/state/use-repo-context";
import { useCloudSession } from "@/state/cloud-workspace";
import { Button } from "@/components/ui/button";
import { DeleteButton } from "@/components/ui/icon-action-button";
import { Accordion, controlClass } from "@/components/ui/finance";
import {
  savedPasswordsSchema,
  type SavedPassword,
} from "@/lib/statement-review";
import type { FinancialImportsClient } from "./financial-imports";

type LocalCredential = {
  id: string;
  kind: string;
  refId: string | null;
  createdAt: number | null;
};

/** Masked display text for a credential; no plaintext is ever shown. */
function credentialLabel(entry: SavedPassword | LocalCredential): string {
  const isLocal = "refId" in entry;
  const kindLabel = isLocal ? (entry.kind === "pdfDemat" ? "Demat" : "Statement") : "Authenticated";
  const scope = isLocal
    ? entry.refId
    : entry.institutionKey ?? entry.accountId ?? null;
  return `${kindLabel} · ${scope ?? "any scope"}`;
}

type PasswordsPanelProps = {
  /** Authenticated financial imports client (cloud vault). */
  client?: FinancialImportsClient | undefined;
  /** Signed-in owner id for authenticated vault operations. */
  ownerId?: string | null;
};

export function PasswordsPanel({ client, ownerId = null }: PasswordsPanelProps) {
  const ctx = useRepoContext();
  const session = useCloudSession();
  const authenticatedOwnerId = ownerId ?? session?.ownerId ?? null;
  const localReady = Boolean(ctx);
  const authenticatedReady = Boolean(client && authenticatedOwnerId && !session?.guest);

  const [local, setLocal] = useState<LocalCredential[] | undefined>(undefined);
  const [localError, setLocalError] = useState("");
  const [saved, setSaved] = useState<SavedPassword[] | undefined>(undefined);
  const [savedError, setSavedError] = useState("");
  const [localBusy, setLocalBusy] = useState(false);
  const [savedBusy, setSavedBusy] = useState(false);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [confirmScope, setConfirmScope] = useState<"local" | "saved">("local");
  const [localAdd, setLocalAdd] = useState<{
    kind: string;
    refId: string;
    password: string;
  } | null>(null);
  const [localAddError, setLocalAddError] = useState("");

  const loadLocal = useCallback(async () => {
    if (!ctx) return;
    setLocalBusy(true);
    setLocalError("");
    try {
      const statementSecrets = await secretsService(ctx).listByKind("pdfStatement");
      const dematSecrets = await secretsService(ctx).listByKind("pdfDemat");
      const combined: LocalCredential[] = [
        ...statementSecrets.map((s) => ({
          id: s.id,
          kind: "pdfStatement",
          refId: s.refId ?? null,
          createdAt: s.createdAt,
        })),
        ...dematSecrets.map((s) => ({
          id: s.id,
          kind: "pdfDemat",
          refId: s.refId ?? null,
          createdAt: s.createdAt,
        })),
      ];
      combined.sort(
        (a, b) =>
          (b.createdAt ?? 0) - (a.createdAt ?? 0) || a.id.localeCompare(b.id),
      );
      setLocal(combined);
    } catch (error) {
      setLocalError(error instanceof Error ? error.message : "Could not load local passwords.");
    } finally {
      setLocalBusy(false);
    }
  }, [ctx]);

  const loadSaved = useCallback(async () => {
    if (!client || !authenticatedOwnerId) return;
    setSavedBusy(true);
    setSavedError("");
    try {
      const result = await client.json(savedPasswordsSchema, "/passwords");
      setSaved((result as { credentials: SavedPassword[] }).credentials);
    } catch (error) {
      setSavedError(
        error instanceof Error ? error.message : "Could not load saved passwords.",
      );
    } finally {
      setSavedBusy(false);
    }
  }, [client, authenticatedOwnerId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadLocal();
    void loadSaved();
  }, [loadLocal, loadSaved]);

  async function removeLocal(id: string): Promise<boolean> {
    if (!ctx) return false;
    return secretsService(ctx).remove(id);
  }

  async function removeSaved(id: string): Promise<void> {
    if (!client || !authenticatedOwnerId) return;
    await client.json(z.unknown(), "/passwords", {
      operation: "delete",
      id,
    });
    void loadSaved();
  }

  async function addLocal(): Promise<void> {
    if (!ctx) return;
    if (!localAdd) return;
    setLocalAddError("");
    setLocalBusy(true);
    try {
      const savedResult = await secretsService(ctx).set({
        kind: localAdd.kind as "pdfStatement" | "pdfDemat",
        ...(localAdd.refId ? { refId: localAdd.refId } : {}),
        plaintext: localAdd.password,
      });
      if (!savedResult.ok) {
        setLocalAddError(savedResult.error?.message ?? "Could not save the local password.");
        return;
      }
      setLocalAdd(null);
      await loadLocal();
    } catch (error) {
      setLocalAddError(
        error instanceof Error ? error.message : "Could not save the local password.",
      );
    } finally {
      setLocalBusy(false);
    }
  }

  function handleRemove(scope: "local" | "saved", id: string): void {
    setConfirmScope(scope);
    setConfirmId(id);
  }

  function cancelConfirm(): void {
    setConfirmId(null);
  }

  async function confirmRemove(): Promise<void> {
    const id = confirmId;
    const scope = confirmScope;
    if (!id) return;
    setConfirmId(null);
    try {
      if (scope === "local") {
        const removed = await removeLocal(id);
        if (!removed) setLocalError("That local password is no longer stored.");
        else await loadLocal();
      } else {
        await removeSaved(id);
      }
    } catch (error) {
      if (scope === "local")
        setLocalError(error instanceof Error ? error.message : "Remove failed.");
      else setSavedError(error instanceof Error ? error.message : "Remove failed.");
    }
  }

  return (
    <section className="space-y-4" aria-labelledby="passwords-management">
      <h2 id="passwords-management" className="font-semibold text-sm">
        Saved passwords
      </h2>
      <p className="text-sm text-muted-foreground">
        Passwords are encrypted and never shown in plaintext. Removing a password only affects
        future unlock attempts — it does not delete imported financial records.
      </p>

      {/* Replacement guidance */}
      <details className="rounded-md border p-3 text-sm">
        <summary className="cursor-pointer font-medium">Credential replacement</summary>
        <div className="mt-2 space-y-2 text-muted-foreground">
          <p>
            Authenticated (cloud) credentials are replaced through the document unlock flow in
            Statement review: unlock the statement with the new password, then choose to remember
            it. Replacement requires a successful unlock and an unlock token — it cannot be bypassed
            for arbitrary password editing. Local (device) credentials are added as new entries
            through the add flow below; existing local credentials remain until explicitly removed.
            No plaintext is ever revealed, and no credential is silently overwritten.
          </p>
        </div>
      </details>

      {/* Local device vault */}
      <Accordion title="On this device (local)">
        <div className="mt-3 space-y-3 text-sm">
          <p className="text-muted-foreground">
            Stored in this device&apos;s encrypted local vault. Not transferred to any cloud workspace.
          </p>
          {localBusy && local === undefined ? (
            <p role="status">Loading local passwords…</p>
          ) : localError ? (
            <p role="alert" className="text-destructive">
              {localError}{" "}
              <button type="button" className="underline" onClick={loadLocal}>
                Retry
              </button>
            </p>
          ) : local === undefined || local.length === 0 ? (
            <p>No local passwords saved.</p>
          ) : (
            <ul className="divide-y rounded border">
              {local.map((entry) => (
                <li key={entry.id} className="flex flex-wrap items-center justify-between gap-2 p-2">
                  <span className="break-words">{credentialLabel(entry)}</span>
                  <DeleteButton
                    label={`Remove local password ${entry.id}`}
                    disabled={localBusy}
                    onClick={() => handleRemove("local", entry.id)}
                  />
                </li>
              ))}
            </ul>
          )}
          {!localBusy && (
            <>
              {localAdd ? (
                <form
                  onClick={(e) => e.stopPropagation()}
                  onSubmit={(e) => {
                    e.preventDefault();
                    void addLocal();
                  }}
                  className="space-y-2 rounded border p-3 bg-muted/50"
                >
                  <label className="flex flex-col gap-1">
                    <span className="text-xs font-medium">PDF password</span>
                    <input
                      className={controlClass}
                      type="password"
                      autoComplete="off"
                      required
                      minLength={1}
                      maxLength={256}
                      onChange={(e) =>
                        setLocalAdd((prev) =>
                          prev ? { ...prev, password: e.target.value } : null
                        )
                      }
                    />
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="text-xs font-medium">Scope (e.g. card last-4 or sender)</span>
                    <input
                      className={controlClass}
                      type="text"
                      required
                      maxLength={100}
                      onChange={(e) =>
                        setLocalAdd((prev) =>
                          prev ? { ...prev, refId: e.target.value } : null
                        )
                      }
                    />
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="text-xs font-medium">Kind</span>
                    <select
                      className={controlClass}
                      onChange={(e) =>
                        setLocalAdd((prev) =>
                          prev ? { ...prev, kind: e.target.value } : null
                        )
                      }
                    >
                      <option value="pdfStatement">Statement PDF</option>
                      <option value="pdfDemat">Demat PDF</option>
                    </select>
                  </label>
                  {localAddError && (
                    <p role="alert" className="text-destructive text-xs">{localAddError}</p>
                  )}
                  <div className="flex gap-2">
                    <Button type="submit" size="sm" disabled={localBusy}>
                      Save local password
                    </Button>
                    <button
                      type="button"
                      onClick={() => setLocalAdd(null)}
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              ) : (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    setLocalAdd({ kind: "pdfStatement", refId: "", password: "" })
                  }
                >
                  Add local PDF password
                </Button>
              )}
            </>
          )}
        </div>
      </Accordion>

      {/* Authenticated vault */}
      {authenticatedReady && (
        <Accordion title="Authenticated (cloud)">
          <div className="mt-3 space-y-3 text-sm">
            <p className="text-muted-foreground">
              Stored in your authenticated workspace (AES-256-GCM, owner-scoped). Available on any
              signed-in device. New passwords are saved when you unlock a statement and choose to
              remember it.
            </p>
            {savedBusy && saved === undefined ? (
              <p role="status">Loading saved passwords…</p>
            ) : savedError ? (
              <p role="alert" className="text-destructive">
                {savedError}{" "}
                <button type="button" className="underline" onClick={loadSaved}>
                  Retry
                </button>
              </p>
            ) : saved === undefined || saved.length === 0 ? (
              <p>No saved passwords.</p>
            ) : (
              <ul className="divide-y rounded border">
                {saved.map((entry) => (
                  <li key={entry.id} className="flex flex-wrap items-center justify-between gap-2 p-2">
                    <span className="break-words">{credentialLabel(entry)}</span>
                    <DeleteButton
                      label={`Remove saved password ${entry.id}`}
                      disabled={savedBusy}
                      onClick={() => handleRemove("saved", entry.id)}
                    />
                  </li>
                ))}
              </ul>
            )}
          </div>
        </Accordion>
      )}

      {!authenticatedReady && !localReady && (
        <div className="rounded-lg border bg-card p-4 text-sm text-muted-foreground">
          No credential vault is available on this device or in your session.
        </div>
      )}

      {/* Removal confirmation dialog */}
      {confirmId && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center"
          role="dialog"
          aria-modal="true"
          aria-label="Confirm removal"
        >
          <div className="fixed inset-0 bg-black/40 backdrop-blur-sm" onClick={cancelConfirm} />
          <div className="bg-card p-6 rounded-lg shadow-lg border w-full max-w-sm">
            <h3 className="font-semibold">Remove saved password?</h3>
            <p className="text-sm text-muted-foreground">
              This credential will no longer be used for future PDF unlock attempts. Imported
              financial records are not affected.
            </p>
            <div className="mt-6 flex justify-end gap-2">
              <Button size="sm" variant="outline" onClick={cancelConfirm}>
                Cancel
              </Button>
              <Button size="sm" onClick={confirmRemove}>
                Remove
              </Button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
