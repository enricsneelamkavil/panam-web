"use client";
import { useEffect, useState } from "react";
import { Button } from "../ui/button";
import { controlClass } from "../ui/finance";
import {
  clearUpstoxAccessToken,
  getUpstoxHoldings,
  saveUpstoxAccessToken,
  type UpstoxHoldingDraft,
} from "@/integrations/upstox";
import { secretsService } from "@/data/secrets/aes";
import { investmentsRepository } from "@/data/repositories/investments";
import { useRepoContext } from "@/state/use-repo-context";
import { formatPaise } from "@/domain/money";
import { useAppInit } from "@/state/app-init";
export function UpstoxPanel() {
  const ctx = useRepoContext();
  const appInit = useAppInit();
  const settings = appInit.settings;
  const hidden = settings?.amountsHidden ?? false;
  const [saved, setSaved] = useState<boolean | null>(null);
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [rows, setRows] = useState<UpstoxHoldingDraft[] | null>(null);
  const [last, setLast] = useState("");
  useEffect(() => {
    if (!ctx) return;
    let active = true;
    secretsService(ctx)
      .listByKind("oauth")
      .then((r) => {
        if (active) setSaved(r.some((x) => x.refId === "upstox"));
      })
      .catch(() => {
        if (active) setError("Could not check the saved token.");
      });
    return () => {
      active = false;
    };
  }, [ctx]);
  async function act(kind: "save" | "read" | "disconnect") {
    if (!ctx) return;
    setError("");
    setBusy(true);
    try {
      if (kind === "read") {
        setRows(await getUpstoxHoldings(ctx, await investmentsRepository(ctx).list()));
        setLast(new Date().toLocaleString("en-IN"));
      } else {
        if (kind === "save") await saveUpstoxAccessToken(ctx, token);
        else await clearUpstoxAccessToken(ctx);
        const stored = (await secretsService(ctx).listByKind("oauth")).some(
          (record) => record.refId === "upstox",
        );
        setSaved(stored);
        if (kind === "save" && !stored) throw new Error("Token was not stored");
        setRows(null);
        setLast("");
        setToken("");
      }
    } catch {
      setError(
        "Could not complete this action. Check your access token and connection, then retry.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <details className="report-fold">
      <summary>
        Upstox holdings ·{" "}
        {saved === null ? "Checking authorization" : saved ? "Access token saved" : "Not connected"}
      </summary>
      <div className="mt-4 space-y-3 text-sm">
        <p>
          Use an existing Upstox access token to request a read-only portfolio snapshot. Reviewing
          holdings does not update investment valuations. Disconnect before replacing a saved token.
        </p>
        <label className="block">
          Access token
          <input
            className={`${controlClass} block w-full`}
            type="password"
            autoComplete="off"
            value={token}
            onChange={(e) => setToken(e.target.value)}
          />
        </label>
        <div className="flex flex-wrap gap-2">
          <Button
            disabled={!ctx || saved !== false || busy || !token.trim()}
            onClick={() => void act("save")}
          >
            Save token
          </Button>
          <Button variant="outline" disabled={!saved || busy} onClick={() => void act("read")}>
            Read holdings
          </Button>
          <Button
            variant="ghost"
            className="text-destructive hover:bg-destructive/10 hover:text-destructive focus-visible:text-destructive"
            disabled={!saved || busy}
            onClick={() => void act("disconnect")}
          >
            Disconnect
          </Button>
        </div>
        {error && <p role="alert">{error}</p>}
        {rows && (
          <>
            <p role="status">
              Last retrieved this session: {last} · {rows.length} holdings
            </p>
            <ul className="divide-y">
              {rows.map((r, i) => (
                <li className="flex justify-between gap-2 py-2" key={`${r.name}-${i}`}>
                  {r.name}
                  <span className="money">{hidden ? "••••" : formatPaise(r.currentValueMinor)}</span>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </details>
  );
}
