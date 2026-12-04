"use client";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import type { RecurringPayment } from "@/domain/models/entities";
import { toLocalDate } from "@/domain/dates";
import { recurringPaymentsRepository } from "@/data/repositories/recurring";
import { restartRecurring } from "@/data/repositories/recurring-commands";
import { parseRouteReference } from "@/lib/route-reference";
import { useRepoContext } from "@/state/use-repo-context";

const FIELDS = [{ key: "id", kind: "uuid", label: "recurring ID" }] as const;

export function RecurringResume() {
  return (
    <Suspense fallback={<p>Loading…</p>}>
      <Inner />
    </Suspense>
  );
}
function Inner() {
  const ctx = useRepoContext();
  const router = useRouter();
  const search = useSearchParams().toString();
  const reference = useMemo(() => parseRouteReference(search, FIELDS), [search]);
  const id = reference.status === "ok" ? reference.values.id : null;
  const [payment, setPayment] = useState<RecurringPayment | null>(null);
  const [resumeDate, setResumeDate] = useState("");
  useEffect(() => {
    if (!ctx || !id) return;
    recurringPaymentsRepository(ctx)
      .get(id)
      .then((p) => {
        setPayment(p);
        setResumeDate(
          p?.isPaused ? toLocalDate(ctx.now()) : (p?.startDate ?? toLocalDate(ctx.now())),
        );
      });
  }, [ctx, id]);
  if (!payment || !id) return <p>Loading…</p>;
  async function submit() {
    if (!ctx || !id) return;
    await restartRecurring(ctx, id, toLocalDate(ctx.now()), resumeDate || undefined);
    router.push(`/recurring/detail/?id=${encodeURIComponent(id)}`);
  }
  return (
    <section className="mx-auto max-w-2xl space-y-4">
      <h1 className="text-2xl font-semibold">Resume — {payment.name}</h1>
      <p className="text-sm text-muted-foreground">
        Restart date; clear pause; regenerate; no duplicate.
      </p>
      <label className="block space-y-1">
        <span className="text-sm font-medium">Resume date</span>
        <input
          type="date"
          className="w-full rounded border px-3 py-2"
          value={resumeDate}
          onChange={(e) => setResumeDate(e.target.value)}
        />
      </label>
      <div className="flex gap-2">
        <Button onClick={() => void submit()}>Resume</Button>
        <Button asChild variant="outline">
          <Link href="/recurring/">Cancel</Link>
        </Button>
      </div>
    </section>
  );
}
