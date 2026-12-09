"use client";
import { useEffect, useState } from "react";
import { Button } from "../ui/button";
import {
  connectGoogle,
  disconnectGoogle,
  reauthorizeGoogle,
  GOOGLE_BASE_SCOPES,
  GOOGLE_DRIVE_SCOPE,
  GOOGLE_GMAIL_SCOPE,
  getValidGoogleToken,
  GoogleConnectionError,
  hasGoogleConfiguration,
} from "@/integrations/google";
import { useRepoContext } from "@/state/use-repo-context";
export { GOOGLE_GMAIL_SCOPE, GOOGLE_DRIVE_SCOPE };
export function GoogleConnectionPanel({ scope = GOOGLE_DRIVE_SCOPE }: { scope?: string }) {
  const ctx = useRepoContext();
  const [state, setState] = useState("Checking saved permission…");
  const [revision, refresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const drive = scope === GOOGLE_DRIVE_SCOPE;
  useEffect(() => {
    if (!ctx) return;
    let active = true;
    getValidGoogleToken(ctx)
      .then((t) => {
        if (active)
          setState(
            t.scope.split(" ").includes(scope)
              ? `Authorized until ${new Date(t.expiresAt).toLocaleTimeString("en-IN")}`
              : "Permission required",
          );
      })
      .catch((e) => {
        if (active)
          setState(
            e instanceof GoogleConnectionError && e.kind === "not-connected"
              ? "Not connected"
              : "Authorization needs renewal",
          );
      });
    return () => {
      active = false;
    };
  }, [ctx, scope, revision]);
  async function act(action: "connect" | "renew" | "disconnect") {
    if (!ctx) return;
    setBusy(true);
    setError("");
    try {
      if (action === "disconnect") await disconnectGoogle(ctx);
      else
        await (action === "connect" ? connectGoogle : reauthorizeGoogle)(ctx, [
          ...GOOGLE_BASE_SCOPES,
          scope,
        ]);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Authorization failed. Try connecting again.");
    } finally {
      setBusy(false);
      refresh((v) => v + 1);
    }
  }
  return (
    <section className="admin-section text-sm">
      <p className="text-xs text-muted-foreground">Service authorization</p>
      <h2 className="font-semibold">
        {drive ? "Google Drive" : "Gmail"} · {state}
      </h2>
      <p>
        {drive
          ? "Allow Panam to manage backups in its private app folder."
          : "Allow read-only access to find messages and retrieve attachments. Panam cannot send or change email."}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button
          disabled={!ctx || busy || !hasGoogleConfiguration()}
          onClick={() => void act("connect")}
        >
          Authorize {drive ? "Drive" : "Gmail"}
        </Button>
        <Button
          variant="outline"
          disabled={!ctx || busy || !hasGoogleConfiguration()}
          onClick={() => void act("renew")}
        >
          Renew permission
        </Button>
        <Button
          variant="ghost"
          className="text-destructive hover:bg-destructive/10 hover:text-destructive focus-visible:text-destructive"
          disabled={!ctx || busy}
          onClick={() => void act("disconnect")}
        >
          Disconnect Google services
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        Drive and Gmail request different permissions. Disconnecting removes their shared
        authorization on this device. Your profile stays signed in.
      </p>
      {!hasGoogleConfiguration() && (
        <p>Google authorization is unavailable in this installation. Local files still work.</p>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
