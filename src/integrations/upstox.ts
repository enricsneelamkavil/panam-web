/** Supported Upstox read-only holdings; no confidential browser secret/no backend. */
import { requireHostedIntegrations } from "@/lib/hosted-integrations";
import { secretsService } from "@/data/secrets/aes";
import { runUnitOfWork } from "@/data/repositories/unit-of-work";
import type { RepoContext } from "@/data/repositories/run";
import { matchDematInvestment, type DematMatch, type MatchDematOptions } from "@/domain/import/dematMatcher";
import type { Investment } from "@/domain/models/entities";

export const UPSTOX_HOLDINGS_PATH = "/portfolio/long-term-holdings";
export type UpstoxHoldingDraft = {
  name: string;
  symbol?: string;
  isin?: string;
  quantity: number;
  currentValueMinor: number;
  source: unknown;
  match: DematMatch;
  confirmed: false;
};
export async function saveUpstoxAccessToken(ctx: RepoContext, accessToken: string): Promise<void> {
  requireHostedIntegrations();
  if (!accessToken.trim())
    throw new Error("Access token required; no `api_secret` in browser; no novel auth.");
  const saved = await secretsService(ctx).set({
    kind: "oauth",
    refId: "upstox",
    plaintext: accessToken.trim(),
  });
  if (!saved.ok) throw new Error(saved.error.message);
}
export async function clearUpstoxAccessToken(ctx: RepoContext): Promise<void> {
  const records = await secretsService(ctx).listByKind("oauth");
  const record = records.find((r) => r.refId === "upstox");
  if (record) await runUnitOfWork(ctx, (uow) => secretsService(uow.ctx).remove(record.id));
}
export async function getUpstoxHoldings(
  ctx: RepoContext,
  investments: readonly Investment[] = [],
): Promise<UpstoxHoldingDraft[]> {
  requireHostedIntegrations();
  const records = await secretsService(ctx).listByKind("oauth");
  const record = records.find((r) => r.refId === "upstox");
  if (!record)
    throw new Error("Upstox not connected; no `api_secret`; no novel token exchange; no backend.");
  const secret = await secretsService(ctx).get(record.id);
  if (!secret.ok) throw new Error("Upstox authorization cannot be decrypted; reconnect.");
  let response: Response;
  try {
    response = await fetch(`https://api.upstox.com/v2${UPSTOX_HOLDINGS_PATH}`, {
      headers: { Authorization: `Bearer ${secret.value}`, Accept: "application/json" },
    });
  } catch {
    throw new Error(
      "Upstox network/CORS failed; no insecure proxy; no novel backend; no novel endpoint; no token shown.",
    );
  }
  if (!response.ok)
    throw new Error(
      `Upstox request failed ${response.status}; reauthorize/supported API required; no novel; no novel output.`,
    );
  const body = (await response.json()) as { status?: string; data?: unknown };
  const data = body.data;
  const rows = Array.isArray(data) ? data : [];
  return rows.flatMap((row) => {
    const h = row as {
      name?: string;
      tradingsymbol?: string;
      symbol?: string;
      isin?: string;
      instrument_key?: string;
      quantity?: number;
      last_price?: number;
      close_price?: number;
    };
    const name = h.name ?? h.tradingsymbol ?? h.symbol;
    const quantity = h.quantity;
    const price = h.last_price ?? h.close_price;
    if (!name || !Number.isFinite(quantity) || !Number.isFinite(price)) return [];
    const currentValueMinor = Math.round((quantity ?? 0) * (price ?? 0) * 100);
    return [
      {
        name,
        ...(h.tradingsymbol ? { symbol: h.tradingsymbol } : h.symbol ? { symbol: h.symbol } : {}),
        ...(h.isin ? { isin: h.isin } : {}),
        quantity: quantity ?? 0,
        currentValueMinor,
        source: row,
        match: matchDematInvestment(name, investments, { isin: h.isin ?? "" } as const satisfies MatchDematOptions),
        confirmed: false as const,
      },
    ];
  });
}
