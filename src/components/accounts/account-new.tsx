"use client";

import { useEffect, useState } from "react";

import { accountsRepository } from "@/data/repositories/accounts";
import { useRepoContext } from "@/state/use-repo-context";

import { AccountForm } from "./account-form";

export function AccountNew() {
  const ctx = useRepoContext();
  const [hasOtherCash, setHasOtherCash] = useState(false);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!ctx) return;
    let cancelled = false;
    accountsRepository(ctx)
      .list()
      .then((accounts) => {
        if (!cancelled) {
          setHasOtherCash(accounts.some((a) => a.type === "cash"));
          setReady(true);
        }
      })
      .catch(() => {
        if (!cancelled) setReady(true);
      });
    return () => {
      cancelled = true;
    };
  }, [ctx]);

  if (!ready) {
    return (
      <p role="status" aria-busy="true" className="text-sm text-muted-foreground">
        Loading…
      </p>
    );
  }

  return <AccountForm mode="create" hasOtherCash={hasOtherCash} />;
}
