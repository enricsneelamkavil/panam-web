"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { z } from "zod";

import { Button } from "@/components/ui/button";
import { FilterChip } from "@/components/ui/filter-chip";
import {
  statementStatus,
  STATEMENT_STATUS_LABEL,
  statementsSchema,
  type Statement,
} from "@/lib/statement-review";
import { investmentsSchema, type InvestmentImportView } from "@/lib/investment-review";
import { fetchRun, importsOverview } from "@/lib/financial-imports";
import type { FinancialImportsClient } from "./financial-imports";
import { Results } from "./financial-imports";
import type { DocumentSession } from "./statement-import-screen";

const dateTime = new Intl.DateTimeFormat("en-IN", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "Asia/Kolkata",
});

type HistoryKind = "gmail" | "statement" | "investment" | "local";
type HistorySource = "Authenticated" | "Local device";
type HistoryStatusGroup = "all" | "in-progress" | "needs-review" | "failed" | "complete";

type HistoryCounts = {
  imported: number;
  linked: number;
  rejected: number;
  pending: number;
  total: number;
  // Investment approvals apply evidence to holdings; they do not create newly posted
  // ledger transactions. Applied evidence without a linked cash payment is neutral
  // holding evidence, reported separately from imported/linked transaction counts.
  applied: number;
};

type HistoryItem = {
  kind: HistoryKind;
  id: string;
  source: HistorySource;
  title: string;
  subtitle: string;
  occurredAt: Date;
  statusLabel: string;
  statusTone: "default" | "success" | "warning" | "destructive";
  statusGroup: HistoryStatusGroup;
  counts: HistoryCounts;
  detail: React.ReactNode;
  transactionId?: string;
};

function countsFromStatementLines(lines: Statement["lines"]): HistoryCounts {
  let imported = 0;
  let linked = 0;
  let rejected = 0;
  let pending = 0;
  for (const line of lines) {
    if (line.decision === "imported") {
      if (line.linkedExisting) linked += 1;
      else if (line.linkedExisting === false) imported += 1;
    } else if (line.decision === "ignored") {
      rejected += 1;
    } else {
      pending += 1;
    }
  }
  return { imported, linked, rejected, pending, total: lines.length, applied: 0 };
}

function countsFromInvestmentLines(lines: InvestmentImportView["lines"]): HistoryCounts {
  let applied = 0;
  let linked = 0;
  let rejected = 0;
  let pending = 0;
  for (const line of lines) {
    if (line.decision === "applied") {
      applied += 1;
      if (line.transactionId) linked += 1;
    } else if (line.decision === "ignored") {
      rejected += 1;
    } else {
      pending += 1;
    }
  }
  // Investment approvals apply evidence to existing investments: none are newly posted
  // ledger transactions. Applied evidence linked to an existing cash payment is reported
  // as linked; applied evidence without a linked cash payment is neutral holding evidence,
  // not a new posting.
  return { imported: 0, linked, rejected, pending, total: lines.length, applied };
}

function statementItem(statement: Statement): HistoryItem {
  const status = statementStatus(statement);
  const label = STATEMENT_STATUS_LABEL[status];
  const counts = countsFromStatementLines(statement.lines);
  let tone: HistoryItem["statusTone"] = "default";
  let group: HistoryStatusGroup = "complete";
  switch (status) {
    case "password-required":
    case "needs-review":
    case "partially-reviewed":
    case "unlocked":
    case "source-added":
      group = "needs-review";
      tone = "warning";
      break;
    case "incomplete-extraction":
    case "malformed":
      group = "failed";
      tone = "destructive";
      break;
    case "source-removed":
      group = "complete";
      tone = "default";
      break;
    default:
      group = "complete";
      tone = counts.imported > 0 ? "success" : "default";
  }
  return {
    kind: "statement",
    id: statement.id,
    source: "Authenticated",
    title: statement.sourceName || "(Unnamed statement)",
    subtitle: `Statement · SHA-256 ${statement.sha256.slice(0, 16)}…`,
    occurredAt: new Date(statement.createdAt),
    statusLabel: label,
    statusTone: tone,
    statusGroup: group,
    counts,
    detail: (
      <div className="text-sm space-y-2">
        <p>
          Period:{ " "}
          {statement.metadata?.periodStart || statement.metadata?.periodEnd
            ? `${statement.metadata.periodStart ?? "–"} – ${statement.metadata.periodEnd ?? "–"}`
            : "Unknown"}
        </p>
        {counts.pending > 0 && (
          <p>{counts.pending} line{counts.pending === 1 ? "" : "s"} awaiting review.</p>
        )}
        {counts.linked > 0 && (
          <p>
            {counts.linked} line{counts.linked === 1 ? "" : "s"} linked to existing transactions.
          </p>
        )}
      </div>
    ),
  };
}

function investmentItem(importView: InvestmentImportView): HistoryItem {
  const counts = countsFromInvestmentLines(importView.lines);
  let group: HistoryStatusGroup = "complete";
  let tone: HistoryItem["statusTone"] = "default";
  if (counts.pending > 0) {
    group = "needs-review";
    tone = "warning";
  } else if (counts.applied > 0) {
    tone = "success";
  }
  return {
    kind: "investment",
    id: importView.id,
    source: "Authenticated",
    title: importView.sourceName || "(Unnamed investment statement)",
    subtitle: `Investment statement · SHA-256 ${importView.sha256.slice(0, 16)}…`,
    occurredAt: new Date(importView.createdAt),
    statusLabel: counts.pending > 0 ? "Needs review" : "Reviewed",
    statusTone: tone,
    statusGroup: group,
    counts,
    detail: (
      <div className="text-sm space-y-2">
        <p>
          Format: {importView.metadata?.format ?? importView.metadata?.currency ?? "Unknown"}
        </p>
        {counts.applied > 0 && (
          <p>{counts.applied} applied investment record{counts.applied === 1 ? "" : "s"}.</p>
        )}
        {counts.linked > 0 && (
          <p>
            {counts.linked} linked to an existing cash payment{counts.linked === 1 ? "" : "s"}.
          </p>
        )}
        {counts.pending > 0 && (
          <p>{counts.pending} line{counts.pending === 1 ? "" : "s"} awaiting approval.</p>
        )}
      </div>
    ),
  };
}

function gmailItem(run: z.infer<typeof fetchRun>): HistoryItem {
  let group: HistoryStatusGroup = "complete";
  let tone: HistoryItem["statusTone"] = "default";
  let label: string;
  switch (run.status) {
    case "pending":
    case "retry":
    case "rate_limited":
      group = "in-progress";
      tone = "warning";
      label = "Fetch in progress";
      break;
    case "reauthorize":
      group = "needs-review";
      tone = "warning";
      label = "Reconnect Gmail";
      break;
    case "stopped":
      group = "complete";
      tone = "default";
      label = "Stopped";
      break;
    case "complete":
      group = "complete";
      tone = run.staged > 0 ? "success" : "default";
      label = "Complete";
      break;
    default:
      group = "complete";
      tone = "default";
      label = run.status;
  }
  return {
    kind: "gmail",
    id: run.id,
    source: "Authenticated",
    title: "Gmail fetch",
    subtitle: `${run.finishedRules} of ${run.totalRules} rules checked`,
    occurredAt: new Date(run.startedAt),
    statusLabel: label,
    statusTone: tone,
    statusGroup: group,
    counts: {
      imported: 0,
      linked: 0,
      rejected: 0,
      pending: run.staged,
      total: run.matched,
      applied: 0,
    },
    detail: (
      <div className="text-sm space-y-2">
        <p>
          {run.matched} message{run.matched === 1 ? "" : "s"} matched · {run.staged} new staged
          for review.
        </p>
        {run.omitted > 0 && <p>{run.omitted} with omitted content.</p>}
        {run.retryAt && (
          <p>Retry after {dateTime.format(new Date(run.retryAt))} (India time).</p>
        )}
      </div>
    ),
  };
}

function localItem(session: DocumentSession): HistoryItem {
  let group: HistoryStatusGroup = "complete";
  let tone: HistoryItem["statusTone"] = "default";
  let label: string;
  switch (session.status) {
    case "idle":
    case "processing":
      group = "in-progress";
      tone = "warning";
      label = session.status === "processing" ? "Extracting…" : "Queued";
      break;
    case "passwordRequired":
      group = "needs-review";
      tone = "warning";
      label = "Password required";
      break;
    case "failed":
      group = "failed";
      tone = "destructive";
      label = "Failed";
      break;
    case "noExtractableText":
      group = "complete";
      tone = "default";
      label = "No readable text";
      break;
    case "ready":
      group = "complete";
      tone = "default";
      label = "Ready for review";
      break;
  }
  const document = session.document;
  const sections = document?.sections.length ?? 0;
  const lines = document?.lines.length ?? 0;
  const unattributed = document?.unattributed.length ?? 0;
  return {
    kind: "local",
    id: session.id,
    source: "Local device",
    title: session.file.name,
    subtitle: `${session.file.size} bytes · SHA-256 ${session.contentDigest?.slice(0, 16) ?? "–"}…`,
    occurredAt: new Date(),
    statusLabel: label,
    statusTone: tone,
    statusGroup: group,
    counts: { imported: 0, linked: 0, rejected: 0, pending: lines, total: lines, applied: 0 },
    detail: (
      <div className="text-sm space-y-2">
        <p>
          {sections} section{sections === 1 ? "" : "s"} · {lines} extracted line{lines === 1 ? "" : "s"}
        </p>
        {unattributed > 0 && (
          <p>{unattributed} unattributed row{unattributed === 1 ? "" : "s"} cannot be posted.</p>
        )}
        <p className="text-xs text-muted-foreground">
          Local-device session only. Extraction sessions do not survive reload; prepare and review
          sections to persist candidates to the local review queue.
        </p>
        <Link href="/flow/new/?mode=statement" className="text-xs underline text-sm">
          Open local review queue
        </Link>
      </div>
    ),
  };
}

type ImportHistoryPanelProps = {
  client: FinancialImportsClient;
  ownerId: string;
  /** Gmail fetch runs from the authenticated imports overview (server-persisted). */
  gmailHistory: z.infer<typeof fetchRun>[];
  /** Targets (accounts/investments) for resolving staged-source associations. */
  targets?: z.infer<typeof importsOverview>["targets"];
  /** Local manual PDF document sessions (transient, this device only). */
  localSessions: DocumentSession[];
};

export function ImportHistoryPanel({
  client,
  ownerId,
  gmailHistory,
  targets,
  localSessions,
}: ImportHistoryPanelProps) {
  const [statements, setStatements] = useState<Statement[] | undefined>(undefined);
  const [investments, setInvestments] = useState<InvestmentImportView[] | undefined>(undefined);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const [sourceFilter, setSourceFilter] = useState<HistoryKind | "all">("all");
  const [statusFilter, setStatusFilter] = useState<HistoryStatusGroup>("all");
  /** Which Gmail run's staged sources are expanded (to resume/add to review). */
  const [expandedRunId, setExpandedRunId] = useState<string | undefined>(undefined);

  useEffect(() => {
    let alive = true;
    let controller: AbortController | null = null;
    async function load() {
      controller = new AbortController();
      setError("");
      try {
        const [stmtResult, invResult] = await Promise.all([
          client
            .json(statementsSchema, "/statements?offset=0")
            .catch(() => null),
          client.json(investmentsSchema, "/investments?offset=0").catch(() => null),
        ]);
        if (!alive) return;
        if (stmtResult) setStatements(stmtResult.statements);
        if (invResult) setInvestments(invResult.imports);
      } catch {
        if (!alive) return;
        setError("Could not load authenticated import history. Refresh to try again.");
      }
    }
    void load();
    return () => {
      alive = false;
      controller?.abort();
    };
    // Stable primitives only; avoid depending on unstable session/object identity (FI2.14).
  }, [client, ownerId, reload]);

  // Build unified chronological history from persisted records only.
  const items = useMemo<HistoryItem[]>(() => {
    const collected: HistoryItem[] = [];
    if (sourceFilter === "all" || sourceFilter === "statement") {
      (statements ?? []).forEach((s) => collected.push(statementItem(s)));
    }
    if (sourceFilter === "all" || sourceFilter === "investment") {
      (investments ?? []).forEach((inv) => collected.push(investmentItem(inv)));
    }
    if (sourceFilter === "all" || sourceFilter === "gmail") {
      gmailHistory.forEach((run) => collected.push(gmailItem(run)));
    }
    if (sourceFilter === "all" || sourceFilter === "local") {
      localSessions.forEach((session) => collected.push(localItem(session)));
    }
    collected.sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime());
    if (statusFilter !== "all") {
      return collected.filter((item) => item.statusGroup === statusFilter);
    }
    return collected;
  }, [statements, investments, gmailHistory, localSessions, sourceFilter, statusFilter]);

  const empty = items.length === 0 && statements !== undefined && investments !== undefined;

  const sourceOptions: readonly [HistoryKind | "all", string][] = [
    ["all", "All sources"],
    ["gmail", "Gmail (authenticated)"],
    ["statement", "Statements (authenticated)"],
    ["investment", "Investments (authenticated)"],
    ["local", "Local device"],
  ];
  const statusOptions: readonly [HistoryStatusGroup, string][] = [
    ["all", "All statuses"],
    ["in-progress", "In progress"],
    ["needs-review", "Needs review"],
    ["failed", "Failed"],
    ["complete", "Complete / reviewed"],
  ];

  const totals = items.reduce(
    (acc, item) => ({
      imported: acc.imported + item.counts.imported,
      linked: acc.linked + item.counts.linked,
      rejected: acc.rejected + item.counts.rejected,
      pending: acc.pending + item.counts.pending,
    }),
    { imported: 0, linked: 0, rejected: 0, pending: 0 },
  );

  const toneClass: Record<HistoryItem["statusTone"], string> = {
    default: "border-border text-muted-foreground",
    success: "border-emerald-500/40 bg-emerald-50/40 text-emerald-700",
    warning: "border-amber-500/40 bg-amber-50/40 text-amber-700",
    destructive: "border-destructive/40 bg-destructive/40 text-destructive",
  };

  return (
    <section className="space-y-5" aria-labelledby="import-history">
      <h2 id="import-history" className="font-semibold text-sm">
        Import history
      </h2>
      <p className="text-xs text-muted-foreground">
        Chronological import activity across local-device and authenticated sources. History is
        observational: viewing or filtering never mutates financial records.
      </p>

      <div className="flex flex-wrap gap-2 items-end">
        <FilterChip
          label="Source"
          value={sourceFilter}
          options={sourceOptions}
          onChange={setSourceFilter}
        />
        <FilterChip
          label="Status"
          value={statusFilter}
          options={statusOptions}
          onChange={setStatusFilter}
        />
      </div>

      <div className="grid gap-2 text-xs sm:grid-cols-4">
        {([
          ["Imported", totals.imported, "success"],
          ["Linked", totals.linked, "default"],
          ["Rejected", totals.rejected, "destructive"],
          ["Pending", totals.pending, "warning"],
        ] as const).map(([label, value, tone]) => (
          <div key={label} className={`rounded border p-2 text-sm flex items-center gap-2 ${toneClass[tone]}`}>
            <span className="text-muted-foreground">{label}</span>
            <span className="font-medium ml-auto">{value}</span>
          </div>
        ))}
      </div>

      {error ? (
        <p role="alert" className="rounded border border-destructive/50 bg-destructive/50 p-3 text-sm">
          {error}
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="ml-2"
            onClick={() => {
              setError("");
              setReload((n) => n + 1);
            }}
          >
            Retry
          </Button>
        </p>
      ) : empty ? (
        <p className="rounded border p-4 text-sm text-muted-foreground">
          No import history yet. Statements, investments and Gmail fetches appear here after they
          are processed on this device or in your authenticated workspace.
        </p>
      ) : (
        <ul className="divide-y rounded-lg border">
          {items.map((item) => {
            const expanded = expandedRunId === item.id && item.kind === "gmail";
            return (
              <li key={item.id} className="p-3 sm:p-4">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 flex flex-wrap items-center gap-2">
                    {item.kind === "gmail" ? (
                      <button
                        className="text-left underline font-medium break-words"
                        type="button"
                        aria-expanded={expanded}
                        onClick={() =>
                          setExpandedRunId(expanded ? undefined : item.id)
                        }
                      >
                        {item.title} · {item.statusLabel}
                      </button>
                    ) : (
                      <p className="font-medium break-words">{item.title}</p>
                    )}
                    <span
                      className={`rounded px-1.5 py-0.5 text-xs font-medium ${toneClass[item.statusTone]}`}
                    >
                      {item.statusLabel}
                    </span>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {dateTime.format(item.occurredAt)}
                  </p>
                </div>
                <p className="text-xs text-muted-foreground">
                  {item.source} · {item.subtitle}
                </p>
                <div className="grid gap-2 text-xs sm:grid-cols-5">
                  {([
                    ["Imported", item.counts.imported],
                    ["Linked", item.counts.linked],
                    ["Applied", item.counts.applied],
                    ["Rejected", item.counts.rejected],
                    ["Pending", item.counts.pending],
                  ] as const).map(([label, value]) => (
                    <div key={label} className="flex items-center gap-1">
                      <span className="text-muted-foreground">{label}</span>
                      <span className="font-medium ml-auto">{value}</span>
                    </div>
                  ))}
                </div>
                {item.detail && (
                  <details className="mt-2 rounded-md border p-2 text-sm space-y-2">
                    <summary className="cursor-pointer font-medium">Details</summary>
                    {item.detail}
                  </details>
                )}
                {expanded && item.kind === "gmail" && (
                  <Results client={client} runId={item.id} targets={targets ?? []} />
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
