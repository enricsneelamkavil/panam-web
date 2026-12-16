"use client";
import { BalanceBand, FormPanel, listClass } from "../ui/workspace";
import { PageHeader, FinancialMetric } from "../ui/finance";
import { InvestmentForm } from "./investment-form";
import { InvestmentDisposalForm } from "./investment-disposal-form";
import { InvestmentTransferForm } from "./investment-transfer-form";
import { InvestmentDistributionForm } from "./investment-distribution-form";
import { confirmInvestmentUnits } from "@/data/repositories/investment-disposals";
import { investmentPosition } from "@/domain/services/investment-disposals";
import { InvestmentPurchaseForm } from "./investment-purchase-form";
import { acquisitionCostMinor } from "@/domain/services/investment-lots";
import { lotPaymentId } from "@/data/investment-purchase-links";
import { instrumentLabel } from "./instrument-label";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { EditButton, DeleteButton } from "@/components/ui/icon-action-button";
import type { Investment, InvestmentOccurrence, UUID } from "@/domain/models/entities";
import { parseRupees } from "@/domain/money";
import { startOfLocalDayInstant, toLocalDate } from "@/domain/dates";
import {
  investmentsRepository,
  investmentOccurrencesRepository,
} from "@/data/repositories/investments";
import {
  recordInvestmentContribution,
  reverseInvestmentContribution,
} from "@/data/repositories/linked-payments";
import {
  hasEligibleUnitMovements,
  investedValueMinor,
  investmentMarketValue,
  investmentReturns,
  totalContributedMinor,
} from "@/domain/services/investment";
import { distributionSummary } from "@/domain/services/investment-distributions";
import { valuationConflictState, valuationSnapshot } from "@/domain/services/investment-valuation";
import {
  deleteInvestment,
  resolveInvestmentValuationConflict,
  setPaused,
  type ResolveInvestmentValuationInput,
} from "@/data/repositories/investment-commands";
import { parseRouteReference } from "@/lib/route-reference";
import { useRepoContext } from "@/state/use-repo-context";
import { useDisplayAmount } from "@/components/ui/use-display-amount";

const FIELDS = [{ key: "id", kind: "uuid", label: "investment ID" }] as const;

export function InvestmentDetail() {
  return (
    <Suspense fallback={<p>Loading…</p>}>
      <Inner />
    </Suspense>
  );
}

function Inner() {
  const ctx = useRepoContext();
  const displayAmount = useDisplayAmount();
  const router = useRouter();
  const search = useSearchParams().toString();
  const reference = useMemo(() => parseRouteReference(search, FIELDS), [search]);
  const id = reference.status === "ok" ? reference.values.id : null;
  const [inv, setInv] = useState<Investment | null>(null);
  const [occ, setOcc] = useState<InvestmentOccurrence[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "not-found" | "error">("loading");
  const [reloadKey, setReloadKey] = useState(0);
  const [today, setToday] = useState("");
  const [actual, setActual] = useState<Record<string, string>>({});
  const [resolving, setResolving] = useState(false);
  const [reviewingUnits, setReviewingUnits] = useState(false);
  const [confirmingUnits, setConfirmingUnits] = useState(false);
  const [resolution, setResolution] = useState<{
    kind: "evidence" | "manual";
    valuationId?: UUID;
    amount?: number;
  }>({ kind: "manual" });
  const [contributedOn, setContributedOn] = useState<Record<string, string>>({});
  const [noTx, setNoTx] = useState<Record<string, boolean>>({});
  const [confirm, setConfirm] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [distFormOpen, setDistFormOpen] = useState(false);
  useEffect(() => {
    if (!ctx || !id) return;
    let cancelled = false;
    async function run() {
      const i = await investmentsRepository(ctx!).get(id!);
      if (cancelled) return;
      if (!i) {
        setStatus("not-found");
        return;
      }
      const o = await investmentOccurrencesRepository(ctx!).listByParent(id!);
      if (cancelled) return;
      setInv(i);
      setOcc(o.sort((a, b) => a.dueDate.localeCompare(b.dueDate)));
      setToday(toLocalDate(ctx!.now()));
      setStatus("ready");
    }
    void run().catch(() => {
      if (!cancelled) setStatus("error");
    });
    return () => {
      cancelled = true;
    };
  }, [ctx, id, reloadKey]);
  if (reference.status !== "ok") return <p>Invalid investment reference.</p>;
  if (status === "not-found") return <p>Investment not found.</p>;
  if (status === "error") return <p role="alert">Investment could not be loaded.</p>;
  if (!inv) return <p>Loading…</p>;
  const invested = investedValueMinor(inv, occ);
  const ret = investmentReturns(inv, occ, today);
  const position = investmentPosition(inv, today);
  const hasDisposals = !!inv.disposals?.length;
  const hasTransfers = !!inv.transfers?.length;
  const afterMovement = hasEligibleUnitMovements(inv, today);
  const lots = inv.acquisition?.lots ?? [];
  const canReviewUnits =
    !inv.acquisition?.quantityComplete &&
    lots.length > 0 &&
    lots.every(({ quantity }) => quantity !== undefined);
  const snapshot = valuationSnapshot(inv, today);
  const currentValue = hasTransfers ? investmentMarketValue(inv, today) : snapshot.currentValueMinor;
  const conflictState = valuationConflictState(inv, today);
  const conflictEntries =
    conflictState.kind !== "none"
      ? (inv.valuations ?? []).filter(
          (v) => v.confirmed && v.valuationDate === conflictState.valuationDate,
        )
      : [];
  const pending = occ.filter((o) => !o.isContributed && !o.isBounced);
  const contributed = occ.filter((o) => o.isContributed);
  async function mark(o: InvestmentOccurrence) {
    if (!ctx || !inv) return;
    const a = parseRupees(actual[o.id] ?? (o.expectedAmountMinor / 100).toString());
    if (!a.ok) {
      setMessage(a.error.message);
      return;
    }
    const d = contributedOn[o.id] || today;
    const r = await recordInvestmentContribution(ctx, {
      occurrenceId: o.id,
      investment: inv,
      actualAmountMinor: a.value,
      today,
      occurredAt: startOfLocalDayInstant(d),
      contributedOn: d,
      createTransaction: !noTx[o.id],
    });
    setMessage(r.ok ? `Contributed (${r.value.status}).` : r.error.message);
    setConfirm(null);
    setReloadKey((k) => k + 1);
  }
  async function unmark(o: InvestmentOccurrence) {
    if (!ctx) return;
    const r = await reverseInvestmentContribution(ctx, o.id);
    setMessage(r.ok ? `Uncontributed (${r.value.status}).` : r.error.message);
    setReloadKey((k) => k + 1);
  }

  async function resolveConflict() {
    if (!ctx || !inv || conflictState.kind !== "unresolved") return;
    let resolvedValuationId: UUID | undefined;
    let resolvedMarketValueMinor: number | undefined;
    if (resolution.kind === "evidence" && resolution.valuationId) {
      resolvedValuationId = resolution.valuationId;
      const entry = conflictEntries.find((v) => v.id === resolution.valuationId);
      resolvedMarketValueMinor = entry?.marketValueMinor;
    } else {
      resolvedMarketValueMinor = resolution.amount;
    }
    if (resolvedMarketValueMinor === undefined) {
      setMessage("Choose a value to resolve the conflict.");
      return;
    }
    const input: ResolveInvestmentValuationInput = {
      investmentId: inv.id,
      valuationDate: conflictState.valuationDate,
      resolvedMarketValueMinor,
      ...(resolvedValuationId !== undefined ? { resolvedValuationId } : {}),
    };
    setResolving(true);
    const r = await resolveInvestmentValuationConflict(ctx, input);
    setResolving(false);
    if (!r.ok) {
      setMessage(r.error.message);
      return;
    }
    setMessage("Valuation conflict resolved.");
    setResolution({ kind: "manual" });
    setReloadKey((k) => k + 1);
  }
  return (
    <section className="w-full space-y-4">
      <PageHeader
        back={{ href: "/investments/", label: "Back to investments" }}
        title={inv.name}
        context={`${instrumentLabel[inv.instrumentType]} · ${inv.isRecurring ? "Recurring" : "One-time"} · Since ${inv.date}`}
      >
        {ctx && inv.isRecurring && (
          <Button
            size="sm"
            variant="outline"
            onClick={async () => {
              const result = await setPaused(ctx, inv.id, !inv.isPaused, today);
              if (!result.ok) setMessage(result.error.message);
              else {
                setReloadKey((k) => k + 1);
              }
            }}
          >
            {inv.isPaused ? "Resume" : "Pause"}
          </Button>
        )}
        <FormPanel
          secondary
          label="Edit holding & valuation"
          onChange={() => setReloadKey((k) => k + 1)}
          trigger={(open) => <EditButton label="Edit holding & valuation" onClick={open} />}
        >
          {(actions) => <InvestmentForm mode="edit" investment={inv} {...actions} />}
        </FormPanel>
      </PageHeader>
      <BalanceBand>
        <FinancialMetric large label="Invested" value={displayAmount(invested)} />
        <FinancialMetric
          label={
            currentValue !== undefined && snapshot.lastValuationDate
              ? `${hasDisposals && !hasTransfers ? "Recorded valuation" : "Valuation"} · ${snapshot.lastValuationDate}`
              : "Recorded valuation"
          }
          value={currentValue === undefined ? "Unavailable" : displayAmount(currentValue)}
        />
        <FinancialMetric
          label={afterMovement ? "Unrealized return" : "Valuation return"}
          value={
            ret
              ? `${displayAmount(ret.absoluteReturnMinor)}${ret.percent === null ? "" : ` (${ret.percent.toFixed(2)}%)`}`
              : "—"
          }
        />
      </BalanceBand>
      {conflictState.kind === "unresolved" && (
        <section className="rounded border border-amber-200 bg-amber-50 p-4 space-y-3">
          <p className="text-sm font-medium">
            Valuation conflict on {conflictState.valuationDate}: multiple
            confirmed values ({conflictState.conflictingAmounts
              .map((a) => displayAmount(a))
              .join(", ")}).
          </p>
          <p className="text-sm text-muted-foreground">
            Displaying the previously accepted value{" "}
            {snapshot.currentValueMinor === undefined ? "—" : displayAmount(snapshot.currentValueMinor)}.
          </p>
          <div className="space-y-2">
            <label className="text-xs font-medium">Resolve to</label>
            <div className="flex flex-wrap gap-2">
              {conflictEntries.map((entry) => (
                <Button
                  key={entry.id}
                  size="sm"
                  variant={
                    resolution.kind === "evidence" &&
                    resolution.valuationId === entry.id
                      ? "default"
                      : "outline"
                  }
                  onClick={() => setResolution({ kind: "evidence", valuationId: entry.id })}
                >
                  {displayAmount(entry.marketValueMinor)}
                </Button>
              ))}
              <div className="flex items-end gap-2">
                <input
                  type="text"
                  inputMode="decimal"
                  className="rounded border px-2 py-1 text-sm w-24"
                  placeholder="Manual amount (₹)"
                  value={
                    resolution.kind === "manual" && resolution.amount !== undefined
                      ? (resolution.amount / 100).toString()
                      : ""
                  }
                  onChange={(e) => {
                    const parsed = parseRupees(e.target.value, { allowZero: true });
                    const next: { kind: "manual"; amount?: number } = { kind: "manual" };
                    if (parsed.ok) next.amount = parsed.value;
                    setResolution(next);
                  }}
                />
                <Button
                  size="sm"
                  disabled={
                    resolving ||
                    (resolution.kind === "evidence" ? !resolution.valuationId : resolution.amount === undefined)
                  }
                  onClick={resolveConflict}
                >
                  Confirm resolution
                </Button>
              </div>
            </div>
          </div>
        </section>
      )}
      <p className="text-sm text-muted-foreground">
        {inv.isActive ? "Active" : "Inactive"}
        {inv.isPaused ? " · Paused" : ""} · Autopay {inv.autopayEnabled ? "on" : "off"}
        {inv.upstoxHoldingName ? ` · ${inv.upstoxHoldingName}` : ""}
        {inv.isin ? ` · ISIN ${inv.isin}` : ""}
        {inv.symbol ? ` · ${inv.symbol}` : ""}
        {inv.cadence ? ` · ${inv.cadence}` : ""}
      </p>
      {message ? (
        <p className="text-sm" role="status">
          {message}
        </p>
      ) : null}
      <div className="flex items-center justify-between gap-3">
        <h2 className="font-semibold">Purchases</h2>
        {ctx && (
          <FormPanel secondary label="Record purchase" onChange={() => setReloadKey((key) => key + 1)}>
            {(actions) => <InvestmentPurchaseForm investment={inv} occurrences={occ} today={today} {...actions} />}
          </FormPanel>
        )}
      </div>
      <ul className={listClass}>
        {inv.acquisition?.lots.filter(({ purchase }) => purchase).map((lot) => {
          const cost = acquisitionCostMinor(lot);
          const paymentId = lotPaymentId(lot);
          return (
            <li key={lot.id} className="p-4 text-sm">
              <p>{lot.acquiredOn} · {lot.quantity} units · {cost.ok && cost.value !== undefined
                ? displayAmount(cost.value) : "Acquisition cost unknown"}</p>
              {paymentId ? (
                <Link className="text-xs underline" href={`/flow/detail/?id=${encodeURIComponent(paymentId)}`}>
                  {lot.purchase?.kind === "funded" ? "Funding debit" : "Recorded payment"}
                </Link>
              ) : <p className="text-xs text-muted-foreground">Historical acquisition</p>}
            </li>
          );
        })}
      </ul>
      <section className="space-y-3">
        <div className="flex items-center justify-between gap-3">
          <h2 className="font-semibold">Disposals</h2>
          {ctx && position.ok && (
            <FormPanel
              secondary
              label="Record disposal"
              onChange={() => setReloadKey((key) => key + 1)}
            >
              {(actions) => <InvestmentDisposalForm investment={inv} today={today} {...actions} />}
            </FormPanel>
          )}
        </div>
        {position.ok ? (
          <div className="flex flex-wrap gap-x-6 gap-y-2">
            <FinancialMetric label="Remaining units" value={position.value.quantity} />
            <FinancialMetric
              label="Remaining cost basis"
              value={
                position.value.remainingCostMinor === undefined
                  ? "Unknown"
                  : displayAmount(position.value.remainingCostMinor)
              }
            />
            {position.value.disposalCount > 0 && (
              <FinancialMetric
                label="Realized gain or loss"
                value={
                  position.value.unknownRealizedCount === position.value.disposalCount
                    ? "Unknown"
                    : `${displayAmount(position.value.knownRealizedGainMinor)}${position.value.unknownRealizedCount ? " (partial)" : ""}`
                }
              />
            )}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">{position.error.message}</p>
        )}
        {ctx &&
          canReviewUnits &&
          (reviewingUnits ? (
            <div className="space-y-2 rounded border p-3 text-sm">
              <p>
                Review every recorded acquisition. Confirm only if these lots cover all units
                acquired for this holding.
              </p>
              <ul className="list-disc pl-5">
                {lots.map(({ id, acquiredOn, quantity }) => (
                  <li key={id}>
                    {acquiredOn} · {quantity} units
                  </li>
                ))}
              </ul>
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  disabled={confirmingUnits}
                  onClick={async () => {
                    setConfirmingUnits(true);
                    const result = await confirmInvestmentUnits(ctx, inv.id, lots);
                    setConfirmingUnits(false);
                    setReviewingUnits(false);
                    setMessage(result.ok ? "Acquisition units confirmed." : result.error.message);
                    setReloadKey((key) => key + 1);
                  }}
                >
                  Confirm complete acquisition units
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={confirmingUnits}
                  onClick={() => setReviewingUnits(false)}
                >
                  Cancel
                </Button>
              </div>
            </div>
          ) : (
            <Button size="sm" variant="outline" onClick={() => setReviewingUnits(true)}>
              Review acquisition units
            </Button>
          ))}
        {hasDisposals && (
          <ul className={listClass}>
            {inv.disposals?.map((sale) => (
              <li className="p-4 text-sm" key={sale.id}>
                <p>
                  {sale.disposedOn} · {sale.quantity} units · {displayAmount(sale.netProceedsMinor)}{" "}
                  net
                </p>
                <p>
                  Realized{" "}
                  {sale.realizedGainMinor === undefined
                    ? "return unknown"
                    : displayAmount(sale.realizedGainMinor)}
                </p>
                {sale.proceeds.kind !== "historical" && (
                  <Link
                    className="text-xs underline"
                    href={`/flow/detail/?id=${encodeURIComponent(sale.proceeds.transactionId)}`}
                  >
                    Proceeds credit
                  </Link>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
      {(hasTransfers || (ctx && inv.isin && position.ok && position.value.quantity !== "0")) && (
        <section className="space-y-3">
          <div className="flex items-center justify-between gap-3">
            <h2 className="font-semibold">Transfers</h2>
            {ctx && inv.isin && position.ok && position.value.quantity !== "0" && (
              <FormPanel secondary label="Transfer units" onChange={() => setReloadKey((key) => key + 1)}>
                {(actions) => <InvestmentTransferForm investment={inv} today={today} {...actions} />}
              </FormPanel>
            )}
          </div>
          {hasTransfers && (
            <ul className={listClass}>
              {inv.transfers?.map((transfer) => {
                const incoming = transfer.destinationId === inv.id;
                const peer = incoming ? transfer.sourceId : transfer.destinationId;
                return (
                  <li className="p-4 text-sm" key={transfer.id}>
                    {transfer.transferredOn} · {transfer.quantity} units {incoming ? "received" : "sent"} ·{" "}
                    <Link className="underline" href={`/investments/detail/?id=${encodeURIComponent(peer)}`}>
                      {incoming ? "Source holding" : "Destination holding"}
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}
      {inv.distributions?.length ? (
        <section className="space-y-3">
          <div className="flex flex-wrap gap-x-6 gap-y-2">
            <FinancialMetric label="Dividends" value={displayAmount(distributionSummary(inv)?.dividendsMinor ?? 0)} />
            <FinancialMetric label="Fees" value={displayAmount(distributionSummary(inv)?.feesMinor ?? 0)} />
            <FinancialMetric label="Taxes" value={displayAmount(distributionSummary(inv)?.taxesMinor ?? 0)} />
          </div>
          <ul className={listClass}>
            {inv.distributions.map((d) => (
              <li key={d.id} className="p-4 text-sm">
                <p>
                  {d.kind === "cashDividend" ? "Cash dividend" : d.kind === "fee" ? "Fee" : "Tax"} ·{" "}
                  {d.occurredOn} · {displayAmount(d.netAmountMinor)} net
                </p>
                {d.kind === "cashDividend" && d.withheldAmountMinor !== undefined && (
                  <p className="text-xs">
                    Gross {displayAmount(d.grossAmountMinor)} · withheld {displayAmount(d.withheldAmountMinor)}
                  </p>
                )}
                {d.proceeds.kind !== "historical" && d.proceeds.transactionId && (
                  <Link
                    className="text-xs underline"
                    href={`/flow/detail/?id=${encodeURIComponent(d.proceeds.transactionId)}`}
                  >
                    {d.kind === "cashDividend" ? "Income credit" : "Expense debit"}
                  </Link>
                )}
                {d.reinvestment && (
                  <p className="text-xs text-muted-foreground">
                    Reinvested into acquisition lot · {d.reinvestment.quantity} units @{" "}
                    {d.reinvestment.unitPriceDecimal}
                  </p>
                )}
              </li>
            ))}
          </ul>
          {ctx && (
            <FormPanel secondary label="Record distribution" onChange={() => setDistFormOpen((open) => !open)}>
              {(actions) => (
                <InvestmentDistributionForm
                  {...actions}
                  investment={inv}
                  today={today}
                  onSaved={() => {
                    setDistFormOpen(false);
                    setReloadKey((k) => k + 1);
                  }}
                  onCancel={() => setDistFormOpen(false)}
                />
              )}
            </FormPanel>
          )}
        </section>
      ) : (
        <div className="flex items-center justify-between gap-3">
          <h2 className="font-semibold">Distributions</h2>
          {ctx && (
            <FormPanel secondary label="Record distribution" onChange={() => setDistFormOpen((open) => !open)}>
              {(actions) => (
                <InvestmentDistributionForm
                  {...actions}
                  investment={inv}
                  today={today}
                  onSaved={() => {
                    setDistFormOpen(false);
                    setReloadKey((k) => k + 1);
                  }}
                  onCancel={() => setDistFormOpen(false)}
                />
              )}
            </FormPanel>
          )}
        </div>
      )}
      <h2 className="font-semibold">Contribution history & schedule</h2>
      <p className="text-xs text-muted-foreground">
        {contributed.length} recorded · {displayAmount(totalContributedMinor(occ))} contributed on
        schedule · {pending.length} scheduled
      </p>
      <ul className={listClass}>
        {occ.map((o) => (
          <li key={o.id} className="p-4 text-sm">
            <p className="font-medium">
              {o.dueDate} · {displayAmount(o.expectedAmountMinor)} ·{" "}
              {o.isContributed
                ? `contributed ${o.contributedDate ?? ""} ${o.actualAmountMinor !== undefined ? displayAmount(o.actualAmountMinor) : ""}`
                : o.isBounced
                  ? `bounced ${o.bouncedDate ?? ""}`
                  : o.isPaused
                    ? "paused"
                    : o.dueDate < today
                      ? "overdue"
                      : "scheduled"}
            </p>
            {o.linkedTransactionId ? (
              <Link
                className="text-xs underline"
                href={`/flow/detail/?id=${encodeURIComponent(o.linkedTransactionId)}`}
              >
                linked transaction
              </Link>
            ) : (
              <span className="text-xs text-muted-foreground">
                no linked transaction
                {o.isContributed ? " (explicit no-transaction or legacy; not fabricated)" : ""}
              </span>
            )}
            {!o.isContributed && confirm === o.id ? (
              <div className="mt-1 grid gap-1 sm:grid-cols-3">
                <input
                  className="rounded border px-2 py-1"
                  aria-label="Contribution amount"
                  inputMode="decimal"
                  value={actual[o.id] ?? (o.expectedAmountMinor / 100).toString()}
                  onChange={(e) => setActual({ ...actual, [o.id]: e.target.value })}
                />
                <input
                  aria-label="Contribution date"
                  type="date"
                  className="rounded border px-2 py-1"
                  value={contributedOn[o.id] ?? today}
                  onChange={(e) => setContributedOn({ ...contributedOn, [o.id]: e.target.value })}
                />
                <label className="flex items-center gap-1">
                  <input
                    type="checkbox"
                    checked={noTx[o.id] ?? false}
                    onChange={(e) => setNoTx({ ...noTx, [o.id]: e.target.checked })}
                  />
                  no transaction
                </label>
              </div>
            ) : null}
            <div className="mt-1 flex gap-1">
              {!o.isContributed && !o.isBounced ? (
                confirm === o.id ? (
                  <>
                    <Button size="sm" onClick={() => void mark(o)}>
                      Confirm contributed
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => setConfirm(null)}>
                      Cancel
                    </Button>
                  </>
                ) : (
                  <Button size="sm" variant="outline" onClick={() => setConfirm(o.id)}>
                    Mark contributed
                  </Button>
                )
              ) : null}
              {o.isContributed ? (
                <Button size="sm" variant="outline" onClick={() => void unmark(o)}>
                  Reverse contribution
                </Button>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
      <div className="rounded border p-3">
        {confirmDelete ? (
          <div className="flex gap-2">
            <Button
              variant="destructive"
              onClick={async () => {
                if (ctx) {
                  const result = await deleteInvestment(ctx, inv.id);
                  if (!result.ok) {
                    setDeleteError(result.error.message);
                    return;
                  }
                  router.push("/investments/");
                }
              }}
            >
              Confirm delete
            </Button>
            <Button variant="outline" onClick={() => setConfirmDelete(false)}>
              Cancel
            </Button>
          </div>
        ) : (
          <DeleteButton label="Delete investment" onClick={() => setConfirmDelete(true)} />
        )}
        <p className="mt-1 text-xs text-muted-foreground">
          {deleteError || "Deletes this holding and its schedule."} Linked transactions remain in
          your accounts.
        </p>
      </div>
    </section>
  );
}
