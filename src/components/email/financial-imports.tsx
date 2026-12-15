"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";import { z } from "zod";

import { TransactionEmailReviews } from "./transaction-email-reviews";
import { StatementReviews, STAGED_STATEMENT_EVENT } from "./statement-reviews";
import { InvestmentReviews, STAGED_INVESTMENT_EVENT } from "./investment-reviews";
import { RetentionControls } from "./retention-controls";
import { StatementImportScreen } from "./statement-import-screen";
import { PasswordsPanel } from "./passwords-panel";
import { Button } from "@/components/ui/button";
import { EditButton, DeleteButton } from "@/components/ui/icon-action-button";
import { PageHeader } from "@/components/ui/finance";
import {
  importsOverview,
  importKinds,
  ruleFields,
  runSources,
  runStatus,
  savedRule,
} from "@/lib/financial-imports";
import { useCloudSession } from "@/state/cloud-workspace";

const endpoint = "/api/financial-imports";
const field = "w-full rounded-md border bg-background px-3 py-2";
const dateTime = new Intl.DateTimeFormat("en-IN", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "Asia/Kolkata",
});
const statuses = {
  pending: "Ready to resume",
  rate_limited: "Gmail rate limit reached",
  retry: "Fetch interrupted. Resume to retry.",
  reauthorize: "Reconnect Gmail to resume",
  complete: "Complete",
  stopped: "Stopped",
};
const newRule = {
  sender: "",
  subjectContains: "",
  kind: "transaction",
  targetId: null,
  enabled: true,
} as const;

type Overview = z.infer<typeof importsOverview>;
type SavedRule = z.infer<typeof savedRule>;
type Rule = z.infer<typeof ruleFields>;
export type FinancialImportsClient = ReturnType<typeof importsClient>;
type Client = FinancialImportsClient;

function importsClient(ownerId: string, signal: AbortSignal) {
  async function request(path = "", body?: object) {
    const multipart = body instanceof FormData;
    const response = await fetch(endpoint + path, {
      signal,
      cache: "no-store",
      headers: {
        "X-Panam-Workspace-Owner": ownerId,
        ...(body && !multipart && { "Content-Type": "application/json" }),
      },
      ...(body && { method: "POST", body: multipart ? body : JSON.stringify(body) }),
    });
    if (!response.ok) {
      const error = z
        .object({ error: z.string() })
        .safeParse(await response.json().catch(() => null));
      throw new Error(error.data?.error ?? "Financial Imports is unavailable. Try again online.");
    }
    return response;
  }
  return {
    request,
    async json<T>(schema: z.ZodType<T>, path = "", body?: object) {
      return schema.parse(await (await request(path, body)).json());
    },
  };
}

const stagedReviews = [
  { kind: "statement", event: STAGED_STATEMENT_EVENT, label: "statement" },
  { kind: "demat", event: STAGED_INVESTMENT_EVENT, label: "investment" },
] as const;

function RuleEditor({
  existing,
  targets,
  save,
  cancel,
}: {
  existing: SavedRule | undefined;
  targets: Overview["targets"];
  save: (rule: Rule) => void;
  cancel: () => void;
}) {
  const [rule, setRule] = useState<Rule>(existing ?? newRule);
  const [error, setError] = useState("");
  const available = targets.filter(
    ({ group }) => group === (rule.kind === "demat" ? "investment" : "account"),
  );
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const parsed = ruleFields.safeParse(rule);
    if (parsed.success) save(parsed.data);
    else setError("Enter one full sender address and check the rule fields.");
  }
  return (
    <form onSubmit={submit} className="space-y-3 rounded-lg border p-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <label>
          Sender email
          <input
            className={field}
            type="email"
            required
            maxLength={254}
            value={rule.sender}
            onChange={(event) => setRule({ ...rule, sender: event.target.value })}
          />
        </label>
        <label>
          Subject contains (optional)
          <input
            className={field}
            maxLength={200}
            value={rule.subjectContains}
            onChange={(event) => setRule({ ...rule, subjectContains: event.target.value })}
          />
        </label>
        <label>
          Import type
          <select
            className={field}
            value={rule.kind}
            onChange={(event) =>
              setRule({
                ...rule,
                kind: ruleFields.shape.kind.parse(event.target.value),
                targetId: null,
              })
            }
          >
            {Object.entries(importKinds).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label>
          {rule.kind === "demat" ? "Investment (optional)" : "Financial account (optional)"}
          <select
            className={field}
            value={rule.targetId ?? ""}
            onChange={(event) => setRule({ ...rule, targetId: event.target.value || null })}
          >
            <option value="">Unmapped</option>
            {rule.targetId && !available.some((target) => target.id === rule.targetId) && (
              <option value={rule.targetId}>Unavailable mapping</option>
            )}
            {available.map((target) => (
              <option key={target.id} value={target.id}>
                {target.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label className="flex items-center gap-2">
        <input
          type="checkbox"
          checked={rule.enabled}
          onChange={(event) => setRule({ ...rule, enabled: event.target.checked })}
        />
        Enabled
      </label>
      {error && <p role="alert">{error}</p>}
      <div className="flex gap-2">
        <Button type="submit">Save rule</Button>
        <Button type="button" variant="outline" onClick={cancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function Results({
  client,
  runId,
  targets,
}: {
  client: Client;
  runId: string;
  targets: Overview["targets"];
}) {
  const [page, setPage] = useState(0);
  const [result, setResult] = useState<z.infer<typeof runSources>>();
  const [body, setBody] = useState<{ id: string; text: string | null }>();
  const [error, setError] = useState("");
  useEffect(() => {
    let current = true;
    client
      .json(runSources, `/sources/${runId}?offset=${page * 20}`)
      .then((data) => {
        if (current) setResult(data);
      })
      .catch(() => {
        if (current) setError("Could not load staged sources.");
      });
    return () => {
      current = false;
    };
  }, [client, runId, page]);

  async function download(id: string, filename: string) {
    setError("");
    try {
      const file = await client.request(`/attachment/${id}`);
      const url = URL.createObjectURL(await file.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      setError("Could not download the attachment.");
    }
  }

  async function readBody(id: string) {
    setError("");
    try {
      const data = await client.json(z.object({ body: z.string().nullable() }), `/body/${id}`);
      setBody({ id, text: data.body });
    } catch {
      setError("Could not load the message text.");
    }
  }

  return (
    <div className="space-y-3">
      {error && <p role="alert">{error}</p>}
      {!result && !error && <p role="status">Loading sources…</p>}
      {result?.sources.length === 0 && <p>No messages matched.</p>}
      <ul className="divide-y rounded-lg border">
        {result?.sources.map((source) => (
          <li className="space-y-2 p-3" key={source.id}>
            <p className="font-medium break-words">{source.subject || "(No subject)"}</p>
            <p className="break-words text-muted-foreground">
              {source.sender} · {dateTime.format(new Date(source.receivedAt))} · Staged
            </p>
            {source.associations.map((match) => {
              const target = targets.find(
                ({ id, group }) =>
                  id === match.targetId &&
                  group === (match.kind === "demat" ? "investment" : "account"),
              );
              return (
                <p key={match.ruleId}>
                  {importKinds[match.kind]} ·{" "}
                  {target?.name ?? (match.targetId ? "Mapping unavailable" : "Unmapped")}
                </p>
              );
            })}
            {source.omittedAttachments > 0 && (
              <p>{source.omittedAttachments} unsupported or unavailable attachments</p>
            )}
            {source.contentOmitted && <p>The message exceeded the content limit.</p>}
            <div className="flex flex-wrap gap-2">
              {!source.contentOmitted && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    body?.id === source.id ? setBody(undefined) : void readBody(source.id)
                  }
                >
                  {body?.id === source.id ? "Hide message text" : "Show message text"}
                </Button>
              )}
              {source.attachments.map((file) => (
                <Button
                  className="h-auto max-w-full break-all whitespace-normal"
                  size="sm"
                  variant="outline"
                  key={file.id}
                  onClick={() => void download(file.id, file.filename)}
                >
                  Download {file.filename}
                </Button>
              ))}
              {stagedReviews
                .flatMap(({ kind, event, label }) =>
                  source.attachments.map((file) => (
                    <Button
                      className="h-auto max-w-full break-all whitespace-normal"
                      size="sm"
                      key={`staged-${kind}-${file.id}`}
                      onClick={() =>
                        window.dispatchEvent(
                          new CustomEvent(event, {
                            detail: { messageId: source.id, attachmentId: file.id },
                          }),
                        )
                      }
                    >
                      Add {file.filename} to {label} review
                    </Button>
                  )),
                )}
            </div>
            {body?.id === source.id && (
              <pre className="max-h-64 overflow-auto rounded bg-muted p-3 break-words whitespace-pre-wrap">
                {body.text ?? "No supported message text was staged."}
              </pre>
            )}
          </li>
        ))}
      </ul>
      <Pagination
        page={page}
        more={result?.more ?? false}
        change={(next) => {
          setBody(undefined);
          setResult(undefined);
          setPage(next);
        }}
      />
    </div>
  );
}

function Pagination({
  page,
  more,
  change,
}: {
  page: number;
  more: boolean;
  change: (page: number) => void;
}) {
  if (!page && !more) return null;
  return (
    <div className="flex gap-2">
      <Button size="sm" variant="outline" disabled={!page} onClick={() => change(page - 1)}>
        Previous
      </Button>
      <Button size="sm" variant="outline" disabled={!more} onClick={() => change(page + 1)}>
        Next
      </Button>
    </div>
  );
}

function ImportsWorkspace({ ownerId }: { ownerId: string }) {
  const [state, setState] = useState<Overview>();
  const [client, setClient] = useState<Client>();
  const [error, setError] = useState("");
  const [oauth, setOauth] = useState("");
  const [fetchError, setFetchError] = useState("");
  const [busy, setBusy] = useState(false);
  const [edit, setEdit] = useState<SavedRule | "new">();
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<string>();

  useEffect(() => {
    const controller = new AbortController();
    const api = importsClient(ownerId, controller.signal);
    void api
      .json(importsOverview)
      .then((data) => {
        if (!controller.signal.aborted) setState(data);
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setError("Could not load Financial Imports. Reconnect and refresh.");
      })
      .finally(() => {
        if (controller.signal.aborted) return;
        setClient(api);
        const auth = new URLSearchParams(location.search).get("auth");
        if (!auth) return;
        setOauth(
          auth === "gmail-connected"
            ? "Gmail authorization complete."
            : auth === "consent"
              ? "Grant Gmail read access using your signed-in Google account."
              : "Google authorization could not be completed. Try connecting again.",
        );
        window.history.replaceState(window.history.state, "", location.pathname);
      });
    return () => controller.abort();
  }, [ownerId]);

  useEffect(() => {
    if (!client || busy) return;
    let current = true;
    function refreshVisibleRules() {
      void client
        ?.json(importsOverview, `?offset=${page * 20}`)
        .then((data) => {
          if (current) setState(data);
        })
        .catch(() => {});
    }
    window.addEventListener("focus", refreshVisibleRules);
    window.addEventListener("online", refreshVisibleRules);
    return () => {
      current = false;
      window.removeEventListener("focus", refreshVisibleRules);
      window.removeEventListener("online", refreshVisibleRules);
    };
  }, [client, busy, page]);

  async function refresh(offset = page) {
    if (!client) return;
    setState(await client.json(importsOverview, `?offset=${offset * 20}`));
    setPage(offset);
  }

  async function act(work: (api: Client) => Promise<void>, reportError = setError) {
    if (!client || busy) return;
    setBusy(true);
    setError("");
    setOauth("");
    reportError("");
    try {
      await work(client);
    } catch (failure) {
      reportError(
        failure instanceof TypeError
          ? "Could not reach Financial Imports. Check your connection and preview sign-in, then try again."
          : failure instanceof z.ZodError || failure instanceof SyntaxError
            ? "The preview returned an unexpected response. Refresh and try again."
            : failure instanceof Error
              ? failure.message
              : "Financial Imports is unavailable. Refresh and try again.",
      );
      await refresh().catch(() => {});
    } finally {
      setBusy(false);
    }
  }

  async function run(api: Client, id: string) {
    const schema = z.object({ status: z.union([runStatus, z.literal("busy")]) });
    let step = 0;
    for (;;) {
      const { status } = await api.json(schema, "/step", { id });
      if (status !== "pending") {
        await refresh(0);
        if (status === "busy")
          setFetchError("A fetch step is running on another device. Refresh for its progress.");
        if (status === "complete") setSelected(id);
        return;
      }
      if (++step % 4 === 0) await refresh(0);
    }
  }

  function start(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (needsRange) {
      const date = z.iso.date();
      if (!date.safeParse(from).success || !date.safeParse(to).success) {
        setFetchError("Choose both From and Through dates before fetching.");
        return;
      }
      if (to < from) {
        setFetchError("Choose a Through date on or after the From date.");
        return;
      }
    }
    void act(async (api) => {
      const schema = z.union([
        z.object({ status: z.literal("busy") }),
        z.object({ status: z.literal("active"), id: z.uuid() }),
      ]);
      const result = await api.json(schema, "/start", from && to ? { range: { from, to } } : {});
      await refresh(0);
      if (result.status === "active") await run(api, result.id);
      else setFetchError("A fetch step is running on another device. Refresh for its progress.");
    }, setFetchError);
  }

  const active = state?.active;
  const needsRange = state?.rules.some((rule) => rule.enabled && rule.needsRange);
  const canFetch = state?.rules.some((rule) => rule.enabled);
  const reconnect = state && (state.connection !== "connected" || active?.status === "reauthorize");
  const retryAt = active?.retryAt && new Date(active.retryAt);

  return (
    <div className="space-y-5">
      <section className="admin-section space-y-3" aria-labelledby="financial-google">
        <h2 className="font-semibold" id="financial-google">
          Google account
        </h2>
        {state && (
          <p className="break-words">
            {state.email} ·{" "}
            {reconnect
              ? state.connection === "disconnected"
                ? "Gmail disconnected"
                : "Gmail needs reauthorization"
              : "Gmail connected"}
          </p>
        )}
        {oauth && <p role="status">{oauth}</p>}
        {error && <p role="alert">{error}</p>}
        {!state && !error && <p role="status">Loading Financial Imports…</p>}
        <div className="flex flex-wrap gap-2">
          {reconnect && (
            <Button
              disabled={busy}
              onClick={() =>
                void act(async (api) => {
                  const result = await api.json(z.object({ url: z.url() }), "/connect", {});
                  window.location.assign(result.url);
                })
              }
            >
              {state.connection === "disconnected" ? "Connect Gmail" : "Reconnect Gmail"}
            </Button>
          )}
          <Button
            variant="outline"
            disabled={busy || !client}
            onClick={() => void act(() => refresh(0))}
          >
            Refresh
          </Button>
        </div>
      </section>

      {state && (
        <>
          <section className="admin-section space-y-3" aria-labelledby="financial-rules">
            <h2 className="font-semibold" id="financial-rules">
              Saved import rules
            </h2>
            {!state.rules.length && <p>Add a sender rule to start fetching financial emails.</p>}
            <ul className="divide-y">
              {state.rules.map((rule) => (
                <li
                  className="flex flex-wrap items-center justify-between gap-2 py-3"
                  key={rule.id}
                >
                  <div className="min-w-0 break-words">
                    <p className="font-medium">{rule.sender}</p>
                    <p className="text-muted-foreground">
                      {importKinds[rule.kind]} · {rule.enabled ? "Enabled" : "Disabled"}
                      {rule.subjectContains && ` · Subject contains “${rule.subjectContains}”`}
                    </p>
                  </div>
                  <div className="flex gap-2">
                    <EditButton
                      label="Edit import rule"
                      disabled={busy}
                      onClick={() => setEdit(rule)}
                    />
                    <DeleteButton
                      label="Delete import rule"
                      disabled={busy}
                      onClick={() => {
                        if (window.confirm(`Delete the import rule for ${rule.sender}?`))
                          void act(async (api) => {
                            await api.request("/rule", {
                              operation: "delete",
                              id: rule.id,
                              version: rule.version,
                            });
                            setEdit(undefined);
                            await refresh();
                          });
                      }}
                    />
                  </div>
                </li>
              ))}
            </ul>
            {edit ? (
              <fieldset disabled={busy}>
                <RuleEditor
                  key={edit === "new" ? "new" : edit.version}
                  existing={edit === "new" ? undefined : edit}
                  targets={state.targets}
                  cancel={() => setEdit(undefined)}
                  save={(rule) =>
                    void act(async (api) => {
                      await api.request(
                        "/rule",
                        edit === "new"
                          ? { operation: "create", rule }
                          : { operation: "edit", id: edit.id, version: edit.version, rule },
                      );
                      setEdit(undefined);
                      await refresh();
                    })
                  }
                />
              </fieldset>
            ) : (
              <Button variant="outline" disabled={busy} onClick={() => setEdit("new")}>
                Add rule
              </Button>
            )}
          </section>

          <section className="admin-section space-y-3" aria-labelledby="financial-fetch">
            <h2 className="font-semibold" id="financial-fetch">
              Fetch emails
            </h2>
            {fetchError && (
              <p role="alert" className="text-destructive">
                {fetchError}
              </p>
            )}
            {active ? (
              <>
                <p role="status">
                  {busy ? "Fetching…" : statuses[active.status]} · {active.finishedRules} of{" "}
                  {active.totalRules} rules checked · {active.staged} new messages
                </p>
                {retryAt && <p>Retry after {dateTime.format(retryAt)} (India time).</p>}
                <div className="flex gap-2">
                  <Button
                    disabled={busy || state.connection !== "connected"}
                    onClick={() => void act((api) => run(api, active.id), setFetchError)}
                  >
                    Resume fetch
                  </Button>
                  <Button
                    variant="outline"
                    disabled={busy}
                    onClick={() =>
                      void act(async (api) => {
                        await api.request("/stop", { id: active.id });
                        await refresh(0);
                      }, setFetchError)
                    }
                  >
                    Stop fetch
                  </Button>
                </div>
              </>
            ) : (
              <form className="space-y-3" onSubmit={start} noValidate>
                {needsRange && (
                  <>
                    <p>
                      Choose the first date range for new or edited rules. Both dates are included
                      in India time.
                    </p>
                    <div className="grid gap-3 sm:grid-cols-2">
                      <label>
                        From{" "}
                        <input
                          className={field}
                          required
                          type="date"
                          value={from}
                          onChange={(event) => setFrom(event.target.value)}
                        />
                      </label>
                      <label>
                        Through{" "}
                        <input
                          className={field}
                          required
                          type="date"
                          value={to}
                          onChange={(event) => setTo(event.target.value)}
                        />
                      </label>
                    </div>
                  </>
                )}
                <Button type="submit" disabled={busy || !canFetch || Boolean(reconnect)}>
                  {busy ? "Starting fetch…" : "Fetch Everything"}
                </Button>
              </form>
            )}
            <p className="text-muted-foreground">
              Fetching stages matching messages for review. Review transactions below or open a
              local import screen for downloaded files.
            </p>
          </section>

          {client && (
            <TransactionEmailReviews
              client={client}
              ownerId={ownerId}
              lastFetch={state.history[0]?.id}
            />
          )}
          {client && <StatementReviews client={client} ownerId={ownerId} />}
          {client && <InvestmentReviews client={client} ownerId={ownerId} />}
          {client && <RetentionControls client={client} />}
          <section className="admin-section space-y-3" aria-labelledby="financial-history">
            <h2 className="font-semibold" id="financial-history">
              Import history
            </h2>
            {!state.history.length && <p>No finished fetches yet.</p>}
            <ul className="divide-y">
              {state.history.map((entry) => (
                <li className="space-y-3 py-3" key={entry.id}>
                  <button
                    className="text-left underline"
                    type="button"
                    aria-expanded={selected === entry.id}
                    onClick={() => setSelected(selected === entry.id ? undefined : entry.id)}
                  >
                    {dateTime.format(new Date(entry.startedAt))} · {statuses[entry.status]}
                  </button>
                  <p className="text-muted-foreground">
                    {entry.matched} matched · {entry.staged} new · {entry.finishedRules} of{" "}
                    {entry.totalRules} rules checked
                    {entry.omitted > 0 && ` · ${entry.omitted} with omitted content`}
                  </p>
                  {selected === entry.id && client && (
                    <Results client={client} runId={entry.id} targets={state.targets} />
                  )}
                </li>
              ))}
            </ul>
            <Pagination
              page={page}
              more={state.moreHistory}
              change={(next) => void act(() => refresh(next))}
            />
          </section>
        </>
      )}
    </div>
  );
}

export function FinancialImports() {
  const session = useCloudSession();
  const [client, setClient] = useState<FinancialImportsClient>();
  const [ownerId, setOwnerId] = useState<string>();
  useEffect(() => {
    const controller = new AbortController();
    if (session) {
      const api = importsClient(session.ownerId, controller.signal);
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setClient(api);
      setOwnerId(session.ownerId);
    } else {
      setClient(undefined);
      setOwnerId(undefined);
    }
    return () => controller.abort();
  }, [session?.ownerId]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <section className="space-y-5">
      <PageHeader title="Financial Imports" context="Integrations" />
      {/* Local manual PDF import — always available on this device. Distinct from the cloud
          Gmail flow below; local entries are never uploaded or merged into a cloud workspace
          without explicit action (FI2.13.2 offline/authenticated bridge). */}
      <section className="rounded-lg border bg-card p-4 space-y-3">
        <h3 className="text-sm font-semibold">Manual PDF statements (local)</h3>
        <p className="text-sm text-muted-foreground">
          Upload one or more bank/card statement PDFs. Each document is extracted, unlocked and
          reviewed independently on this device; one problem document never blocks its siblings.
          Local candidates are never silently transferred to an authenticated workspace.
        </p>
        <StatementImportScreen
          key={session?.ownerId ?? "local"}
          title="Bank/card statement import"
          source="statement"
          session={session ?? null}
        />
      </section>
      {/* Unified password management entry point: local device vault and authenticated cloud
          vault. Credentials are encrypted, metadata-only in listings, and never shown in
          plaintext. */}
      <section className="rounded-lg border bg-card p-4 space-y-3">
        <PasswordsPanel client={client} ownerId={ownerId ?? null} />
      </section>
      {session?.guest ? (
        <p>
          To connect Gmail,{" "}
          <Link href="/profile/" className="underline">
            link Google from your profile
          </Link>
          .
        </p>
      ) : (
        session && <ImportsWorkspace key={session.ownerId} ownerId={session.ownerId} />
      )}
    </section>
  );
}
