"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { z } from "zod";

import { TYPE_LABEL } from "@/components/transactions/type-label";
import { TransactionSelect } from "@/components/transactions/transaction-select";
import { Button } from "@/components/ui/button";
import { controlClass } from "@/components/ui/finance";
import { isDownloadedWorkspace } from "@/data/repositories/cloud-workspace";
import { hasQueuedWorkspaceChanges } from "@/data/repositories/workspace-sync";
import { useRepoContext } from "@/state/use-repo-context";
import { emailTransactionTypes, transactionEmailText } from "@/domain/import/emailTransaction";
import { formatPaise, parseRupees } from "@/domain/money";
import { PAYMENT_METHOD_LABEL } from "@/domain/services/payment-method";
import {
  emailDraft,
  emailReviews,
  reviewResult,
  type EmailDraft,
  type EmailExtraction,
  type EmailReview,
  type EmailReviews,
  type ReviewInput,
  type ReviewOutcome,
} from "@/lib/transaction-email-review";
import { workspaceSyncRequestedEvent } from "@/state/use-workspace-sync";
import { paymentMappingsRepository, hasEvidence, targetIsUnambiguous } from "@/data/repositories/account-mappings";
import type { AccountMappingSource } from "@/domain/models/supporting";
import type { FinancialImportsClient } from "./financial-imports";

const labels: Record<EmailReview["status"], string> = {
  pending: "Pending review",
  incomplete: "Incomplete extraction",
  possible_duplicate: "Possible duplicate",
  duplicate: "Already recorded",
  imported: "Successfully reconciled",
  ignored: "Ignored",
  failed: "Extraction failed",
};
const received = new Intl.DateTimeFormat("en-IN", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "Asia/Kolkata",
});
const inputClass = `${controlClass} w-full`;

function ledgerLink(id: string) {
  return `/flow/detail/?id=${encodeURIComponent(id)}`;
}

function decimalPaise(amount: number | null) {
  if (amount === null) return "";
  const digits = String(amount).padStart(3, "0");
  return `${digits.slice(0, -2)}.${digits.slice(-2)}`;
}

function Choice({
  title,
  value,
  change,
  children,
}: {
  title: string;
  value: string;
  change: (value: string) => void;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id}>{title}</label>
      <TransactionSelect
        id={id}
        aria-label={title}
        value={value}
        onChange={(event) => change(event.target.value)}
      >
        <option value="">Select…</option>
        {children}
      </TransactionSelect>
    </div>
  );
}

/**
 * Derive payment-identity evidence from the extracted transaction evidence,
 * never from the account the user selects. A reliable source requires a
 * normalised institution (a detected statement parser, not "general") plus a
 * usable masked last-four digits on a bank or credit-card identifier.
 */
function paymentSourceFromExtraction(
  extraction: EmailExtraction | null,
): AccountMappingSource | null {
  if (!extraction) return null;
  const institution =
    extraction.parser && extraction.parser !== "general" ? extraction.parser : null;
  const identifier = extraction.identifiers.find(
    (id): id is { kind: "bank" | "creditCard"; lastFour: string } =>
      id.kind === "bank" || id.kind === "creditCard",
  );
  if (!institution || !identifier) return null;
  return {
    institution,
    accountType: identifier.kind,
    lastFourDigits: identifier.lastFour,
  };
}

function ReviewForm({
  review,
  lists,
  busy,
  save,
  confirmPayment,
  paymentSource,
  preselectedAccountId,
}: {
  review: EmailReview;
  lists: EmailReviews;
  busy: boolean;
  save: (draft: EmailDraft) => void;
  /** Explicitly remembers the selected account as the payment-method target (FI2.7). */
  confirmPayment?: (accountId: string) => void;
  /** Payment identity established from extraction evidence, not the target account. */
  paymentSource?: AccountMappingSource | null;
  /** Unambiguous remembered target to preselect; null requires explicit selection. */
  preselectedAccountId?: string | null;
}) {
  const [draft, setDraft] = useState(() => {
    const next = { ...review.draft };
    if (!next.accountId && preselectedAccountId) next.accountId = preselectedAccountId;
    return next;
  });
  const [amount, setAmount] = useState(decimalPaise(draft.amountMinor));
  const [error, setError] = useState("");
  const [rememberPayment, setRememberPayment] = useState(false);
  const selected = lists.accounts.find((account) => account.id === draft.accountId);
  const methods = selected?.methods ?? [
    ...new Set(lists.accounts.flatMap((account) => account.methods)),
  ];
  const extraction = review.extraction;
  const amountLabel =
    extraction?.money?.currency && extraction.money.currency !== "INR"
      ? "Confirmed INR posting amount"
      : "Amount (INR)";
  const appliedPreselection = useRef(false);
  // Apply a late-arriving unambiguous preselection only when the user has not
  // already chosen an account; an explicit choice always wins.
  useEffect(() => {
    if (
      preselectedAccountId &&
      !draft.accountId &&
      !appliedPreselection.current
    ) {
      appliedPreselection.current = true;
      setDraft((d) => ({ ...d, accountId: preselectedAccountId }));
    }
  }, [preselectedAccountId, draft.accountId]);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const parsed = amount.trim() ? parseRupees(amount) : null;
    if (parsed && (!parsed.ok || parsed.value <= 0)) {
      setError(parsed.ok ? "Enter a positive INR amount." : parsed.error.message);
      return;
    }
    const next = emailDraft.safeParse({ ...draft, amountMinor: parsed?.value ?? null });
    if (!next.success) {
      setError("Check the transaction fields and try again.");
      return;
    }
    setError("");
    save(next.data);
    if (
      rememberPayment &&
      draft.accountId &&
      confirmPayment &&
      paymentSource &&
      hasEvidence(paymentSource)
    ) {
      confirmPayment(draft.accountId);
    }
  }
  return (
    <form className="space-y-3" onSubmit={submit}>
      <p className="text-sm text-muted-foreground">
        {review.confirmed
          ? "Saved review details."
          : "Check the suggestions and save your confirmed details."}
        {!review.confirmed &&
          review.accountSuggestion === "ambiguous" &&
          " Account identifiers or mappings need your selection."}
        {!review.confirmed &&
          review.accountSuggestion &&
          review.accountSuggestion !== "ambiguous" &&
          ` Account suggested from ${{ rule: "the saved rule", identifier: "the source identifier", history: "ledger history" }[review.accountSuggestion]}.`}
        {!review.confirmed &&
          review.categorySuggestion &&
          ` Category suggested from ${review.categorySuggestion === "history" ? "ledger history" : "a matching name"}.`}
      </p>
      <fieldset disabled={busy} className="grid gap-3 sm:grid-cols-2">
        <label>
          {amountLabel}
          <input
            className={inputClass}
            inputMode="decimal"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
          />
        </label>
        <Choice
          title="Transaction type"
          value={draft.type ?? ""}
          change={(value) =>
            setDraft({ ...draft, type: emailDraft.shape.type.parse(value || null) })
          }
        >
          {emailTransactionTypes.map((type) => (
            <option key={type} value={type}>
              {TYPE_LABEL[type]}
            </option>
          ))}
        </Choice>
        <label>
          Transaction date (India)
          <input
            className={inputClass}
            type="date"
            value={draft.localDate ?? ""}
            onChange={(e) => setDraft({ ...draft, localDate: e.target.value || null })}
          />
        </label>
        <label>
          Transaction time (India, optional)
          <input
            className={inputClass}
            type="time"
            step="1"
            value={draft.time ?? ""}
            onChange={(e) => setDraft({ ...draft, time: e.target.value || null })}
          />
        </label>
        <label>
          Merchant or counterparty
          <input
            className={inputClass}
            value={draft.merchantName}
            maxLength={100}
            onChange={(e) => setDraft({ ...draft, merchantName: e.target.value })}
          />
        </label>
        <label>
          Description
          <input
            className={inputClass}
            value={draft.note}
            maxLength={500}
            onChange={(e) => setDraft({ ...draft, note: e.target.value })}
          />
        </label>
        <Choice
          title="Financial account"
          value={draft.accountId ?? ""}
          change={(value) => {
            const account = lists.accounts.find(({ id }) => id === value);
            setDraft({
              ...draft,
              accountId: value || null,
              paymentMethod:
                draft.paymentMethod && account && !account.methods.includes(draft.paymentMethod)
                  ? null
                  : draft.paymentMethod,
            });
          }}
        >
          {lists.accounts.map((account) => (
            <option key={account.id} value={account.id}>
              {account.name}
              {account.lastFourDigits && ` •••• ${account.lastFourDigits}`}
            </option>
          ))}
        </Choice>
        {paymentSource &&
          hasEvidence(paymentSource) &&
          confirmPayment && (
          <label className="flex items-start gap-2 pt-1">
            <input
              type="checkbox"
              checked={rememberPayment}
              onChange={(event) => setRememberPayment(event.target.checked)}
              disabled={busy}
            />
            <span>
              Remember this payment method ({paymentSource.institution} ••••{" "}
              {paymentSource.lastFourDigits})
            </span>
          </label>
        )}
        <Choice
          title="Category"
          value={draft.categoryId ?? ""}
          change={(value) => setDraft({ ...draft, categoryId: value || null })}
        >
          {lists.categories.map(({ id, name }) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </Choice>
        <Choice
          title="Payment method (optional)"
          value={draft.paymentMethod ?? ""}
          change={(value) =>
            setDraft({
              ...draft,
              paymentMethod: emailDraft.shape.paymentMethod.parse(value || null),
            })
          }
        >
          {methods.map((method) => (
            <option key={method} value={method}>
              {PAYMENT_METHOD_LABEL[method]}
            </option>
          ))}
        </Choice>
      </fieldset>
      {!draft.time && draft.localDate && (
        <p className="text-sm text-muted-foreground">
          Date-only entries post at the start of the selected day.
        </p>
      )}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      <Button type="submit" disabled={busy}>
        Save confirmed details
      </Button>
    </form>
  );
}

function SourceEvidence({
  review,
  client,
}: {
  review: EmailReview;
  client: FinancialImportsClient;
}) {
  const extraction = review.extraction;
  const [body, setBody] = useState<string | null>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function showBody() {
    setError("");
    setLoading(true);
    try {
      const result = await client.json(
        z.object({ body: z.string().nullable() }),
        `/body/${review.id}`,
      );
      setBody(result.body === null ? null : transactionEmailText(result.body, review.sourceFormat));
    } catch {
      setError("Could not load the source message.");
    } finally {
      setLoading(false);
    }
  }

  const sourceAmount = extraction?.money;
  const balance = extraction?.available;
  const fields = [
    [
      "Source amount",
      sourceAmount &&
        `${sourceAmount.currency ? sourceAmount.currency + " " : ""}${sourceAmount.negative ? "−" : ""}${sourceAmount.decimal}${sourceAmount.currency ? "" : " (currency unavailable)"}`,
    ],
    ["Explicit INR posting", extraction?.billingPaise && formatPaise(extraction.billingPaise)],
    ["Direction", extraction?.direction],
    ["Merchant", extraction?.merchant],
    [
      "Transaction date (India)",
      extraction?.localDate &&
        extraction.localDate + (extraction.inferredYear ? " (century inferred)" : ""),
    ],
    [
      "Transaction time (India)",
      extraction?.time &&
        extraction.time + (extraction.inferredTimeZone ? " (India time inferred)" : ""),
    ],
    [
      "Account or card ending",
      extraction?.identifiers
        .map(
          ({ kind, lastFour }) =>
            `${kind === "bank" ? "Bank" : kind === "creditCard" ? "Credit card" : "Card"} •••• ${lastFour}`,
        )
        .join(", "),
    ],
    ["Payment method", extraction?.paymentMethod && PAYMENT_METHOD_LABEL[extraction.paymentMethod]],
    [
      "Reference",
      extraction?.reference &&
        `${extraction.reference} (${extraction.referenceKind === "network" ? "network" : extraction.referenceKind})`,
    ],
    [
      "Available balance",
      balance &&
        `${balance.currency ? balance.currency + " " : ""}${balance.negative ? "−" : ""}${balance.decimal}${balance.currency ? "" : " (currency unavailable)"}`,
    ],
    ["Description", extraction?.description],
  ];
  return (
    <details className="space-y-2">
      <summary className="cursor-pointer underline">Source and extraction</summary>
      {extraction ? (
        <dl className="grid gap-x-4 gap-y-2 text-sm sm:grid-cols-2">
          {fields.map(([label, value]) => (
            <div key={label}>
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="break-words">{value || "Unavailable"}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <p>Extraction failed. You can use the source to enter details manually.</p>
      )}
      {body === undefined ? (
        <Button type="button" variant="outline" disabled={loading} onClick={() => void showBody()}>
          {loading ? "Loading…" : "Show source message"}
        </Button>
      ) : body === null ? (
        <p>Source text unavailable.</p>
      ) : (
        <pre className="max-h-72 overflow-auto rounded border p-2 text-xs break-words whitespace-pre-wrap">
          {body}
        </pre>
      )}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
    </details>
  );
}

export function TransactionEmailReviews({
  client,
  lastFetch,
  ownerId,
}: {
  client: FinancialImportsClient;
  ownerId: string;
  lastFetch: string | undefined;
}) {
  const ctx = useRepoContext();
  const [data, setData] = useState<EmailReviews>();
  const [error, setError] = useState("");
  const [outcomes, setOutcomes] = useState<Record<string, ReviewOutcome>>({});
  const [page, setPage] = useState(0);
  const [reload, setReload] = useState(0);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<EmailReview>();
  const [selected, setSelected] = useState<Record<string, string>>({});
  const [overrides, setOverrides] = useState<Record<string, string>>({});
  /** Unambiguous remembered payment target preselected for the open review, if any. */
  const [preselectedAccountId, setPreselectedAccountId] = useState<string | null>(null);

  useEffect(() => {
    if (busy) return;
    let request = 0;
    let alive = true;
    async function load() {
      const sequence = ++request;
      try {
        const result = await client.json(emailReviews, `/reviews?offset=${page * 20}`);
        if (alive && request === sequence) setData(result);
      } catch {
        if (alive && request === sequence)
          setError("Could not load transaction reviews. Refresh to try again.");
      }
    }
    void load();
    window.addEventListener("focus", load);
    window.addEventListener("online", load);
    return () => {
      alive = false;
      window.removeEventListener("focus", load);
      window.removeEventListener("online", load);
    };
  }, [busy, client, page, reload, lastFetch]);

  // Look up a remembered payment mapping for the open review's extracted payment
  // identity and preselect it only when it is unambiguous across compatible accounts.
  useEffect(() => {
    let alive = true;
    async function load() {
      if (!open || !ctx || !data) {
        setPreselectedAccountId(null);
        return;
      }
      const source = paymentSourceFromExtraction(open.extraction);
      if (!source || !hasEvidence(source)) {
        setPreselectedAccountId(null);
        return;
      }
      const candidates = await paymentMappingsRepository(ctx).findCandidates(
        source.institution,
        source.lastFourDigits,
      );
      if (!alive) return;
      if (candidates.length === 1) {
        const mapping = candidates[0]!;
        const unambiguous = targetIsUnambiguous(
          mapping,
          data.accounts.map((a) => ({
            id: a.id,
            type: a.type,
            lastFourDigits: a.lastFourDigits ?? undefined,
          })),
        );
        setPreselectedAccountId(unambiguous ? mapping.targetAccountId : null);
      } else {
        setPreselectedAccountId(null);
      }
    }
    void load();
    return () => {
      alive = false;
    };
  }, [open, ctx, data]);

  async function act(input: ReviewInput) {
    setBusy(true);
    setError("");
    try {
      if (
        input.operation === "approve" &&
        ctx &&
        isDownloadedWorkspace(ctx, ownerId) &&
        (await hasQueuedWorkspaceChanges(ctx))
      ) {
        window.dispatchEvent(new Event(workspaceSyncRequestedEvent));
        setError(
          "This device has pending ledger changes. Once they sync or are resolved, review the matches and try again.",
        );
        return;
      }
      const result = await client.json(reviewResult, "/reviews", input);
      setOutcomes(Object.fromEntries(result.outcomes.map((outcome) => [outcome.id, outcome])));
      if (result.outcomes.some((outcome) => outcome.status === "imported"))
        window.dispatchEvent(new Event(workspaceSyncRequestedEvent));
      if (result.outcomes.some((outcome) => outcome.id === open?.id && outcome.status !== "failed"))
        setOpen(undefined);
      setSelected({});
      setOverrides({});
    } catch {
      setError("Could not complete the review. Refresh and retry.");
    } finally {
      setBusy(false);
    }
  }

  const bulk =
    data?.reviews
      .filter(
        (review) =>
          review.status === "pending" &&
          review.canApprove &&
          selected[review.id] === review.version,
      )
      .map(({ id, version }) => ({ id, version })) ?? [];

  return (
    <section className="admin-section space-y-3" aria-labelledby="transaction-reviews">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold" id="transaction-reviews">
          Transaction review
        </h2>
        <Button
          variant="outline"
          disabled={busy}
          onClick={() => {
            setError("");
            setReload(reload + 1);
          }}
        >
          Refresh reviews
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      {!data && !error && <p role="status">Loading transaction reviews…</p>}
      {data?.reviews.length === 0 && <p>No staged transaction emails on this page.</p>}
      {bulk.length > 0 && (
        <Button
          disabled={busy}
          onClick={() => void act({ operation: "approve", candidates: bulk })}
        >
          Approve selected ({bulk.length})
        </Button>
      )}
      {data && data.reviews.length > 0 && (
        <ul className="divide-y rounded-lg border">
          {data.reviews.map((review) => {
            const terminal = review.status === "imported" || review.status === "ignored";
            const editing = open?.id === review.id;
            const acknowledged =
              overrides[review.id] === review.duplicateToken ? review.duplicateToken : null;
            const outcome = outcomes[review.id];
            return (
              <li key={review.id} className="space-y-3 p-3">
                <div>
                  <h3 className="font-medium break-words">{review.subject || "(No subject)"}</h3>
                  <p className="text-sm break-words text-muted-foreground">
                    {review.sender} · Received {received.format(new Date(review.receivedAt))} ·{" "}
                    {review.linkedExisting && terminal && review.status === "imported"
                      ? "Linked to existing transaction"
                      : labels[review.status]}
                  </p>
                  {review.draft.amountMinor && (
                    <p>
                      {formatPaise(review.draft.amountMinor)}
                      {review.draft.merchantName && ` · ${review.draft.merchantName}`}
                    </p>
                  )}
                  {review.problem && <p className="text-sm">{review.problem}</p>}
                  {review.transactionId && (
                    <Link className="underline" href={ledgerLink(review.transactionId)}>
                      View ledger transaction
                    </Link>
                  )}
                </div>
                <SourceEvidence review={review} client={client} />
                {review.matches.length > 0 && !terminal && (
                  <div className="space-y-1 text-sm">
                    <p>Check these ledger entries before approving.</p>
                    {review.matchCount > review.matches.length && (
                      <p>
                        Showing {review.matches.length} of {review.matchCount} matches.{" "}
                        <Link className="underline" href="/flow/">
                          Open the ledger
                        </Link>{" "}
                        to inspect the rest.
                      </p>
                    )}
                    <ul className="list-inside list-disc">
                      {review.matches.map((match) => (
                        <li key={match.id}>
                          <Link className="underline" href={ledgerLink(match.id)}>
                            {match.localDate} · {formatPaise(match.amountMinor)} · {match.name}
                            {match.imported && " · Email import"}
                          </Link>
                          {match.linkable &&
                            review.confirmed &&
                            !review.problem &&
                            !editing &&
                            review.duplicateToken && (
                              <Button
                                size="sm"
                                variant="outline"
                                className="ml-2"
                                disabled={busy}
                                onClick={() =>
                                  void act({
                                    operation: "approve",
                                    candidates: [
                                      {
                                        id: review.id,
                                        version: review.version,
                                        duplicateToken: review.duplicateToken!,
                                        linkTransactionId: match.id,
                                      },
                                    ],
                                  })
                                }
                              >
                                Link to this transaction
                              </Button>
                            )}
                        </li>
                      ))}
                    </ul>
                    {review.canApprove && review.duplicateToken && (
                      <label className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={Boolean(acknowledged)}
                          disabled={busy}
                          onChange={(event) =>
                            setOverrides({
                              ...overrides,
                              [review.id]: event.target.checked ? review.duplicateToken! : "",
                            })
                          }
                        />
                        I checked the matches and confirmed this is a separate transaction.
                      </label>
                    )}
                  </div>
                )}
                {review.status === "pending" && review.canApprove && !editing && (
                  <label className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={selected[review.id] === review.version}
                      disabled={busy}
                      onChange={(event) =>
                        setSelected({
                          ...selected,
                          [review.id]: event.target.checked ? review.version : "",
                        })
                      }
                    />
                    Select {review.subject || "transaction"} for bulk approval
                  </label>
                )}
                {editing && open.version !== review.version && (
                  <p role="status">
                    This review changed on another device. Close and reopen to see the latest
                    details.
                  </p>
                )}
                {editing && open.version === review.version && (
                  <ReviewForm
                    key={open.version}
                    review={open}
                    lists={data}
                    busy={busy}
                    save={(draft) =>
                      void act({
                        operation: "save",
                        id: open.id,
                        version: open.version,
                        draft,
                      })
                    }
                    // FI2.7: explicitly remember the selected account as a payment-method target.
                    // Source identity is established from extraction evidence (institution +
                    // masked last-four digits on a bank/credit-card identifier), never from the
                    // account the user selects.
                    paymentSource={paymentSourceFromExtraction(open.extraction)}
                    preselectedAccountId={preselectedAccountId}
                    confirmPayment={async (accountId: string) => {
                      if (!ctx || !data) return;
                      const account = data.accounts.find((a) => a.id === accountId);
                      if (!account) return;
                      const source = paymentSourceFromExtraction(open.extraction);
                      if (!source || !hasEvidence(source)) return;
                      try {
                        await paymentMappingsRepository(ctx).confirm(
                          source,
                          accountId,
                          Date.now(),
                        );
                      } catch {
                        // Remembering a payment mapping is advisory; it must not block the review.
                      }
                    }}
                  />
                )}
                {outcome?.status === "failed" && (
                  <p role="alert" className="text-destructive">
                    {outcome.message}
                  </p>
                )}
                {outcome?.status === "saved" && <p role="status">Confirmed details saved.</p>}
                {!terminal && (
                  <div className="flex flex-wrap gap-2">
                    <Button
                      variant="outline"
                      disabled={busy}
                      onClick={() => {
                        setOpen(editing ? undefined : review);
                        setSelected({ ...selected, [review.id]: "" });
                      }}
                    >
                      {editing ? "Close editor" : "Review details"}
                    </Button>
                    {review.canApprove && !editing && (
                      <Button
                        disabled={busy || (review.status === "possible_duplicate" && !acknowledged)}
                        onClick={() =>
                          void act({
                            operation: "approve",
                            candidates: [
                              {
                                id: review.id,
                                version: review.version,
                                ...(acknowledged && { duplicateToken: acknowledged }),
                              },
                            ],
                          })
                        }
                      >
                        Approve
                      </Button>
                    )}
                    <Button
                      variant="ghost"
                      disabled={busy}
                      onClick={() =>
                        void act({
                          operation: "ignore",
                          id: review.id,
                          version: review.version,
                        })
                      }
                    >
                      Ignore
                    </Button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <div className="flex gap-2">
        {page > 0 && (
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => {
              setData(undefined);
              setOpen(undefined);
              setPage(page - 1);
            }}
          >
            Previous reviews
          </Button>
        )}
        {data?.more && (
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => {
              setData(undefined);
              setOpen(undefined);
              setPage(page + 1);
            }}
          >
            Next reviews
          </Button>
        )}
      </div>
    </section>
  );
}
