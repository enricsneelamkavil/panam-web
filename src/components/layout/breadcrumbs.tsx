"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useState } from "react";
import { ChevronRight, Home } from "lucide-react";

import { accountsRepository } from "@/data/repositories/accounts";
import { categoriesRepository } from "@/data/repositories/categories";
import { lendingEntriesRepository } from "@/data/repositories/lending";
import { creditCardEmisRepository, loansRepository } from "@/data/repositories/loans";
import { peopleRepository } from "@/data/repositories/people";
import { recurringPaymentsRepository } from "@/data/repositories/recurring";
import { investmentsRepository } from "@/data/repositories/investments";
import { transactionsRepository } from "@/data/repositories/transactions";
import type { RepoContext } from "@/data/repositories/run";
import { TYPE_LABEL } from "@/components/transactions/type-label";
import { useAppInit } from "@/state/app-init";
import { useLockStore } from "@/state/use-lock-store";
import { appLockActive } from "./app-lock";
import { cn } from "@/lib/utils";

type Crumb = { label: string; href?: string };

const HOME: Crumb = { label: "Home", href: "/today/" };
const OVERVIEW: Crumb = { label: "Overview", href: "/today/" };
const SETTINGS: Crumb = { label: "Settings", href: "/settings/" };
const COMMITMENTS: Crumb = { label: "Commitments", href: "/recurring/" };
const INTEGRATIONS: Crumb = { label: "Integrations", href: "/email/" };
const PEOPLE: Crumb = { label: "People", href: "/lending/" };

function normalize(pathname: string): string {
  return pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
}

function hrefWithQuery(path: string, key: string, value: string): string {
  return `${path}?${key}=${encodeURIComponent(value)}`;
}

function makeTrail(...items: Crumb[]): Crumb[] {
  return [HOME, ...items];
}

function baseTrail(pathname: string, search: URLSearchParams): Crumb[] {
  const path = normalize(pathname);
  const id = search.get("id");

  switch (path) {
    case "/today":
      return makeTrail();
    case "/today/categories":
      return makeTrail(OVERVIEW, { label: "Category breakdown" });
    case "/today/dues":
      return makeTrail(OVERVIEW, { label: "Upcoming dues" });
    case "/flow":
      return makeTrail({ label: "Transactions" });
    case "/flow/new":
      return makeTrail({ label: "Transactions", href: "/flow/" }, { label: "Add transaction" });
    case "/flow/search":
      return makeTrail({ label: "Transactions", href: "/flow/" }, { label: "Search transactions" });
    case "/flow/detail":
      return makeTrail({ label: "Transactions", href: "/flow/" }, { label: "Transaction" });
    case "/accounts":
      return makeTrail({ label: "Accounts" });
    case "/accounts/new":
      return makeTrail({ label: "Accounts", href: "/accounts/" }, { label: "Add account" });
    case "/accounts/detail":
      return makeTrail({ label: "Accounts", href: "/accounts/" }, { label: "Account" });
    case "/accounts/detail/edit":
      return makeTrail(
        { label: "Accounts", href: "/accounts/" },
        { label: "Account", ...(id ? { href: hrefWithQuery("/accounts/detail/", "id", id) } : {}) },
        { label: "Edit account" },
      );
    case "/cards":
      return makeTrail({ label: "Credit cards" });
    case "/cards/detail":
      return makeTrail({ label: "Credit cards", href: "/cards/" }, { label: "Credit card" });
    case "/cards/detail/payment":
      return makeTrail(
        { label: "Credit cards", href: "/cards/" },
        {
          label: "Credit card",
          ...(id ? { href: hrefWithQuery("/cards/detail/", "id", id) } : {}),
        },
        { label: "Record payment" },
      );
    case "/cards/detail/emi/new":
      return makeTrail(
        { label: "Credit cards", href: "/cards/" },
        {
          label: "Credit card",
          ...(id ? { href: hrefWithQuery("/cards/detail/", "id", id) } : {}),
        },
        { label: "New EMI" },
      );
    case "/investments":
      return makeTrail({ label: "Investments" });
    case "/investments/new":
      return makeTrail(
        { label: "Investments", href: "/investments/" },
        { label: "Add investment" },
      );
    case "/investments/detail":
      return makeTrail({ label: "Investments", href: "/investments/" }, { label: "Investment" });
    case "/investments/detail/edit":
      return makeTrail(
        { label: "Investments", href: "/investments/" },
        {
          label: "Investment",
          ...(id ? { href: hrefWithQuery("/investments/detail/", "id", id) } : {}),
        },
        { label: "Edit investment" },
      );
    case "/analyze":
      return makeTrail({ label: "Insights" });
    case "/recurring":
      return makeTrail(COMMITMENTS);
    case "/recurring/new":
      return makeTrail(COMMITMENTS, { label: "Add recurring" });
    case "/recurring/detail":
      return makeTrail(COMMITMENTS, { label: "Recurring payment" });
    case "/recurring/detail/edit":
      return makeTrail(
        COMMITMENTS,
        {
          label: "Recurring payment",
          ...(id ? { href: hrefWithQuery("/recurring/detail/", "id", id) } : {}),
        },
        { label: "Edit recurring" },
      );
    case "/recurring/detail/resume":
      return makeTrail(
        COMMITMENTS,
        {
          label: "Recurring payment",
          ...(id ? { href: hrefWithQuery("/recurring/detail/", "id", id) } : {}),
        },
        { label: "Resume recurring" },
      );
    case "/loans":
      return makeTrail(COMMITMENTS, { label: "Loans" });
    case "/loans/new":
      return makeTrail(COMMITMENTS, { label: "Loans", href: "/loans/" }, { label: "Add loan" });
    case "/loans/detail":
      return makeTrail(COMMITMENTS, { label: "Loans", href: "/loans/" }, { label: "Loan" });
    case "/loans/detail/edit":
      return makeTrail(
        COMMITMENTS,
        { label: "Loans", href: "/loans/" },
        { label: "Loan", ...(id ? { href: hrefWithQuery("/loans/detail/", "id", id) } : {}) },
        { label: "Edit loan" },
      );
    case "/emi":
      return makeTrail(COMMITMENTS, { label: "EMIs" });
    case "/emi/detail":
      return makeTrail(COMMITMENTS, { label: "EMIs", href: "/emi/" }, { label: "EMI" });
    case "/emi/detail/edit":
      return makeTrail(
        COMMITMENTS,
        { label: "EMIs", href: "/emi/" },
        { label: "EMI", ...(id ? { href: hrefWithQuery("/emi/detail/", "id", id) } : {}) },
        { label: "Edit EMI" },
      );
    case "/lending":
      return makeTrail(PEOPLE);
    case "/lending/detail":
      return makeTrail(PEOPLE, { label: "Person" });
    case "/lending/detail/settle":
      return makeTrail(
        PEOPLE,
        { label: "Person", ...(id ? { href: hrefWithQuery("/lending/detail/", "id", id) } : {}) },
        { label: "Settle up" },
      );
    case "/lending/detail/entry/new":
      return makeTrail(
        PEOPLE,
        { label: "Person", ...(id ? { href: hrefWithQuery("/lending/detail/", "id", id) } : {}) },
        { label: "Add lending entry" },
      );
    case "/lending/detail/entry/edit":
      return makeTrail(PEOPLE, { label: "Person" }, { label: "Edit lending entry" });
    case "/future":
      return makeTrail({ label: "Financial outlook" });
    case "/replay":
      return makeTrail({ label: "Monthly replay" });
    case "/health":
      return makeTrail({ label: "Data health" });
    case "/chat":
      return makeTrail({ label: "Finance chat" });
    case "/email":
      return makeTrail(INTEGRATIONS);
    case "/email/demat":
      return makeTrail(INTEGRATIONS, { label: "Demat statements" });
    case "/email/demat/match":
      return makeTrail(
        INTEGRATIONS,
        { label: "Demat statements", href: "/email/demat/" },
        { label: "Demat investment match" },
      );
    case "/email/statements":
      return makeTrail(INTEGRATIONS, { label: "Bank/card statement import" });
    case "/email/transactions":
      return makeTrail(INTEGRATIONS, { label: "Gmail transaction import" });
    case "/investments/detail/holding":
      return makeTrail(
        INTEGRATIONS,
        { label: "Demat statements", href: "/email/demat/" },
        { label: "Email holding match" },
      );
    case "/settings":
      return makeTrail(SETTINGS);
    case "/profile":
      return makeTrail(SETTINGS, { label: "Personal profile" });
    case "/backup":
      return makeTrail(SETTINGS, { label: "Data & Backup" });
    case "/settings/dashboard":
      return makeTrail(SETTINGS, { label: "Dashboard layout" });
    case "/settings/categories":
      return makeTrail(SETTINGS, { label: "Categories" });
    case "/settings/categories/detail":
      return makeTrail(
        SETTINGS,
        { label: "Categories", href: "/settings/categories/" },
        { label: "Edit category" },
      );
    case "/settings/merchants":
      return makeTrail(SETTINGS, { label: "Merchants" });
    case "/settings/merchants/detail":
      return makeTrail(
        SETTINGS,
        { label: "Merchants", href: "/settings/merchants/" },
        { label: "Merchant" },
      );
    case "/settings/upi-apps":
      return makeTrail(SETTINGS, { label: "UPI apps" });
    case "/settings/upi-apps/detail":
      return makeTrail(
        SETTINGS,
        { label: "UPI apps", href: "/settings/upi-apps/" },
        { label: "UPI app" },
      );
    default:
      return makeTrail({ label: "Page" });
  }
}

function replaceAt(trail: Crumb[], index: number, patch: Partial<Crumb>): Crumb[] {
  return trail.map((item, i) => (i === index ? { ...item, ...patch } : item));
}

async function resolveDynamicTrail(
  pathname: string,
  search: URLSearchParams,
  ctx: RepoContext,
): Promise<Crumb[] | null> {
  const path = normalize(pathname);
  const id = search.get("id");
  const base = baseTrail(path, search);

  if (path === "/settings/merchants/detail") {
    const name = search.get("name");
    return name ? replaceAt(base, base.length - 1, { label: name }) : base;
  }
  if (path === "/settings/upi-apps/detail") {
    const name = search.get("app");
    return name ? replaceAt(base, base.length - 1, { label: name }) : base;
  }
  if (path === "/lending/detail/entry/new") {
    const personId = search.get("personId") ?? id;
    if (!personId) return base;
    const person = await peopleRepository(ctx).get(personId);
    const personCrumb = {
      label: person?.name || "Person",
      href: hrefWithQuery("/lending/detail/", "id", personId),
    };
    const parentIndex = base.findIndex((item) => item.label === "Person");
    return parentIndex < 0 ? base : replaceAt(base, parentIndex, personCrumb);
  }
  if (path === "/lending/detail/settle") {
    const personId = search.get("personId") ?? id;
    if (!personId) return base;
    const person = await peopleRepository(ctx).get(personId);
    const personCrumb = {
      label: person?.name || "Person",
      href: hrefWithQuery("/lending/detail/", "id", personId),
    };
    const parentIndex = base.findIndex((item) => item.label === "Person");
    return parentIndex < 0 ? base : replaceAt(base, parentIndex, personCrumb);
  }
  if (path === "/lending/detail/entry/edit") {
    if (!id) return base;
    const entry = await lendingEntriesRepository(ctx).get(id);
    const personId = entry?.personId;
    if (!personId) return base;
    const person = await peopleRepository(ctx).get(personId);
    const personCrumb = {
      label: person?.name || "Person",
      href: hrefWithQuery("/lending/detail/", "id", personId),
    };
    const parentIndex = base.findIndex((item) => item.label === "Person");
    return parentIndex < 0 ? base : replaceAt(base, parentIndex, personCrumb);
  }
  if (!id) return null;

  if (path === "/flow/detail") {
    const item = await transactionsRepository(ctx).get(id);
    const label =
      item?.merchantName?.trim() ||
      item?.note?.trim() ||
      (item ? TYPE_LABEL[item.type] : "Transaction");
    return replaceAt(base, base.length - 1, { label });
  }
  if (path === "/accounts/detail" || path === "/accounts/detail/edit") {
    const item = await accountsRepository(ctx).get(id);
    const label = item?.name || "Account";
    return replaceAt(base, path.endsWith("/edit") ? base.length - 2 : base.length - 1, { label });
  }
  if (
    path === "/cards/detail" ||
    path === "/cards/detail/payment" ||
    path === "/cards/detail/emi/new"
  ) {
    const item = await accountsRepository(ctx).get(id);
    const label = item?.name || "Credit card";
    return replaceAt(base, 2, { label });
  }
  if (path === "/investments/detail" || path === "/investments/detail/edit") {
    const item = await investmentsRepository(ctx).get(id);
    const label = item?.name || "Investment";
    return replaceAt(base, path.endsWith("/edit") ? base.length - 2 : base.length - 1, { label });
  }
  if (
    path === "/recurring/detail" ||
    path === "/recurring/detail/edit" ||
    path === "/recurring/detail/resume"
  ) {
    const item = await recurringPaymentsRepository(ctx).get(id);
    const label = item?.name || "Recurring payment";
    return replaceAt(
      base,
      path.endsWith("/edit") || path.endsWith("/resume") ? base.length - 2 : base.length - 1,
      { label },
    );
  }
  if (path === "/loans/detail" || path === "/loans/detail/edit") {
    const item = await loansRepository(ctx).get(id);
    const label = item?.name || "Loan";
    return replaceAt(base, path.endsWith("/edit") ? base.length - 2 : base.length - 1, { label });
  }
  if (path === "/emi/detail" || path === "/emi/detail/edit") {
    const item = await creditCardEmisRepository(ctx).get(id);
    const label = item?.name || "EMI";
    return replaceAt(base, path.endsWith("/edit") ? base.length - 2 : base.length - 1, { label });
  }
  if (path === "/lending/detail") {
    const item = await peopleRepository(ctx).get(id);
    return replaceAt(base, base.length - 1, { label: item?.name || "Person" });
  }
  if (path === "/settings/categories/detail") {
    await categoriesRepository(ctx).get(id);
    return base;
  }

  return null;
}

function BreadcrumbTrail() {
  const app = useAppInit();
  const ctx = app.repoContext;
  const pathname = usePathname();
  const params = useSearchParams();
  const searchKey = params.toString();
  const locked = useLockStore((s) => s.locked);
  const appLockReady = useLockStore((s) => s.appLockReady);
  const appLocked = appLockActive(app, locked, appLockReady);
  const path = normalize(pathname);
  const base = useMemo(() => baseTrail(path, new URLSearchParams(searchKey)), [path, searchKey]);
  const key = `${path}?${searchKey}`;
  const [resolved, setResolved] = useState<{ key: string; trail: Crumb[] } | null>(null);

  useEffect(() => {
    if (!ctx || app.status !== "ready" || appLocked) return;
    let cancelled = false;
    void resolveDynamicTrail(path, new URLSearchParams(searchKey), ctx)
      .then((trail) => {
        if (!cancelled && trail) setResolved({ key, trail });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [app.status, appLocked, ctx, key, path, searchKey]);

  if (
    app.status !== "ready" ||
    !app.onboardingCompleted ||
    app.restoring ||
    appLocked ||
    path === "/today"
  )
    return null;

  const trail = resolved?.key === key ? resolved.trail : base;

  return (
    <nav aria-label="Breadcrumb" className="mb-4 min-w-0 text-xs text-muted-foreground">
      <ol className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
        {trail.map((item, index) => {
          const isHome = index === 0;
          const isCurrent = index === trail.length - 1;
          const content = isHome ? (
            <Home className="size-3.5" aria-hidden="true" />
          ) : (
            <span className="max-w-full min-w-0 truncate">{item.label}</span>
          );
          return (
            <li
              key={`${index}-${item.href ?? item.label}`}
              className={cn(
                "flex min-w-0 items-center gap-1.5",
                isCurrent && "max-w-full font-medium text-foreground",
              )}
            >
              {index > 0 ? <ChevronRight className="size-3.5 shrink-0" aria-hidden="true" /> : null}
              {isCurrent || !item.href ? (
                <span
                  className={cn(
                    "flex max-w-full min-w-0 items-center gap-1.5",
                    isCurrent && "truncate",
                  )}
                  aria-current={isCurrent ? "page" : undefined}
                >
                  {content}
                  {isHome ? <span className="sr-only">Home</span> : null}
                </span>
              ) : (
                <Link
                  href={item.href}
                  className="flex max-w-full min-w-0 items-center gap-1.5 rounded-sm hover:text-foreground hover:underline"
                  title={item.label}
                  aria-label={isHome ? "Home" : undefined}
                >
                  {content}
                </Link>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

export function AppBreadcrumbs() {
  return (
    <Suspense fallback={null}>
      <BreadcrumbTrail />
    </Suspense>
  );
}
