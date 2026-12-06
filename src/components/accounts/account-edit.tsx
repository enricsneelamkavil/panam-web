"use client";

import { BackButton } from "@/components/ui/back-button";
import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";

import { Button } from "@/components/ui/button";
import type { Account } from "@/domain/models/entities";
import { accountsRepository } from "@/data/repositories/accounts";
import { parseRouteReference } from "@/lib/route-reference";
import { useRepoContext } from "@/state/use-repo-context";

import { AccountForm } from "./account-form";

const FIELDS = [{ key: "id", kind: "uuid", label: "account ID" }] as const;

export function AccountEdit(actions: Partial<import("@/components/ui/workspace").PanelActions>) {
  const ctx = useRepoContext();
  const searchParams = useSearchParams();
  const search = searchParams.toString();
  const reference = useMemo(() => parseRouteReference(search, FIELDS), [search]);

  const [account, setAccount] = useState<Account | null>(null);
  const [allAccounts, setAllAccounts] = useState<Account[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "not-found" | "error">("loading");

  const id = reference.status === "ok" ? reference.values.id : null;

  useEffect(() => {
    if (!ctx || !id) return;
    let cancelled = false;
    async function run() {
      setStatus("loading");
      const repo = accountsRepository(ctx!);
      try {
        const [found, list] = await Promise.all([repo.get(id!), repo.list()]);
        if (cancelled) return;
        if (!found) {
          setStatus("not-found");
          return;
        }
        setAccount(found);
        setAllAccounts(list);
        setStatus("ready");
      } catch {
        if (!cancelled) setStatus("error");
      }
    }
    void run();
    return () => {
      cancelled = true;
    };
  }, [ctx, id]);

  if (reference.status === "missing") {
    return <ReferencePanel title="Missing reference" message="This link needs an account ID." />;
  }
  if (reference.status === "invalid") {
    return (
      <ReferencePanel
        title="Invalid reference"
        message="The account ID in this link is not valid."
      />
    );
  }
  if (status === "not-found") {
    return <ReferencePanel title="Record not found" message="This account no longer exists." />;
  }
  if (status === "error") {
    return (
      <ReferencePanel title="Could not load account" message="Accounts could not be loaded." />
    );
  }
  if (status === "loading" || !account) {
    return (
      <p role="status" aria-busy="true" className="text-sm text-muted-foreground">
        Loading…
      </p>
    );
  }

  const hasOtherCash = allAccounts.some((a) => a.type === "cash" && a.id !== account.id);

  return (
    <AccountForm
      {...actions}
      mode="edit"
      account={account}
      hasOtherCash={hasOtherCash}
      backHref={`/accounts/detail/?id=${encodeURIComponent(account.id)}`}
    />
  );
}

function ReferencePanel({ title, message }: { title: string; message: string }) {
  return (
    <section className="w-full space-y-4">
      <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
      <p className="text-sm text-muted-foreground">{message}</p>
      <Button asChild variant="outline">
        <BackButton href="/accounts/" label="Back to accounts" />
      </Button>
    </section>
  );
}
