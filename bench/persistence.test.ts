/**
 * Checkpoint 2C — Node + fake-indexeddb persistence benchmark.
 * SIMULATED IndexedDB (fake-indexeddb), NOT actual-browser. Separate from
 * `npm run bench:browser`. Reproducible; bounded timeouts; incomplete recorded.
 */
import "fake-indexeddb/auto";
import { performance } from "node:perf_hooks";
import { writeFileSync, mkdirSync } from "node:fs";
import { describe, it } from "vitest";

import { openDatabase, deleteDatabase } from "../src/data/db/open";
import { applyParsedBackup } from "../src/data/backup/import";
import { restoreBackup } from "../src/data/backup/restore";
import { exportV2Backup, parseV2Backup } from "../src/data/backup/v2";
import {
  runIntegrityCheck,
  scanAmounts,
  scanOrphans,
  recalculateBalances,
  scanEventsDrift,
} from "../src/data/repositories/integrity";
import { rebuildEvents, collectEventDrafts } from "../src/data/repositories/events";
import { createRepoContext } from "../src/data/repositories/run";
import { transactionsRepository } from "../src/data/repositories/transactions";
import { applyTransaction, reverseTransaction } from "../src/domain/services/balance";
import {
  flowTotals,
  categoryTotals,
  netWorthBreakdown,
  monthlyIncomeExpense,
} from "../src/domain/services/aggregation";
import { defaultSettings } from "../src/domain/models/supporting";
import type { PanamDatabase } from "../src/data/db/schema";
import { SIZES, generateDataset, type DatasetSize } from "./generate";

const WARMUP = 1;
const REPS = 5;
const REPS_HEAVY = 3;
const TIMEOUT_MS = 240_000;
const NOW = Date.UTC(2025, 0, 1);

type Sample = { ms: number; ok: boolean; note?: string };
type OpResult = {
  op: string;
  medianMs: number | null;
  minMs: number | null;
  maxMs: number | null;
  reps: number;
  incomplete: number;
  note?: string;
};

function median(nums: number[]): number | null {
  if (!nums.length) return null;
  const s = [...nums].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

async function timed(
  fn: () => Promise<unknown> | unknown,
  timeoutMs = TIMEOUT_MS,
): Promise<Sample> {
  const t0 = performance.now();
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, rej) => {
    timer = setTimeout(() => rej(new Error("benchmark-timeout")), timeoutMs);
  });
  try {
    await Promise.race([Promise.resolve(fn()), timeout]);
    return { ms: performance.now() - t0, ok: true };
  } catch (e) {
    return {
      ms: performance.now() - t0,
      ok: false,
      note: e instanceof Error ? e.message : String(e),
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function benchOp(
  op: string,
  fn: () => Promise<unknown> | unknown,
  opts: { warmup?: number; reps?: number; timeoutMs?: number } = {},
): Promise<OpResult> {
  const warmup = opts.warmup ?? WARMUP;
  const reps = opts.reps ?? REPS;
  const timeoutMs = opts.timeoutMs ?? TIMEOUT_MS;
  for (let i = 0; i < warmup; i++) await timed(fn, timeoutMs);
  const samples: Sample[] = [];
  for (let i = 0; i < reps; i++) samples.push(await timed(fn, timeoutMs));
  const oks = samples.filter((s) => s.ok).map((s) => s.ms);
  const firstNote = samples.find((s) => !s.ok)?.note;
  return {
    op,
    medianMs: median(oks),
    minMs: oks.length ? Math.min(...oks) : null,
    maxMs: oks.length ? Math.max(...oks) : null,
    reps,
    incomplete: samples.filter((s) => !s.ok).length,
    ...(firstNote ? { note: firstNote } : {}),
  };
}

function once(op: string, sample: Sample): OpResult {
  return {
    op,
    medianMs: sample.ms,
    minMs: sample.ms,
    maxMs: sample.ms,
    reps: 1,
    incomplete: sample.ok ? 0 : 1,
    ...(sample.ok ? {} : { note: sample.note ?? "incomplete" }),
  };
}

let seq = 0;
async function freshDb(namePrefix = "bench"): Promise<{ db: PanamDatabase; name: string }> {
  const name = `${namePrefix}-${Date.now()}-${seq++}`;
  const opened = await openDatabase({ name });
  if (!opened.ok) throw new Error("open failed");
  return { db: opened.value.db, name };
}

function addDays(date: string, days: number): string {
  const d = new Date(date + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
function monthStart(date: string): string {
  return date.slice(0, 8) + "01";
}
function fmt(n: number | null): string {
  return n === null ? "n/a" : n.toFixed(2);
}

describe("Checkpoint 2C persistence benchmarks (fake-indexeddb; NOT actual-browser)", () => {
  it("runs all datasets + operations; writes report", async () => {
    const all: Array<{
      size: number;
      results: OpResult[];
      extra: Record<string, number | string>;
    }> = [];
    const env = {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      fakeIndexedDb: true,
      actualBrowser: false,
    };

    for (const size of SIZES as readonly DatasetSize[]) {
      const { entities } = generateDataset(size);
      const { db, name } = await freshDb();
      const results: OpResult[] = [];
      const extra: Record<string, number | string> = {};

      // database initialization
      {
        const initName = `bench-init-${Date.now()}-${seq++}`;
        results.push(
          await benchOp(
            "database-init",
            async () => {
              const o = await openDatabase({
                name: initName + Math.random().toString(36).slice(2),
              });
              if (!o.ok) throw new Error("init");
              o.value.db.close();
            },
            { reps: REPS_HEAVY },
          ),
        );
      }

      // bulk transaction insertion (applyParsedBackup; clear+insert+rebuildEvents+verify inside one rw)
      const populate = async () => {
        const r = await applyParsedBackup(db, {
          version: 2,
          data: { entities, settings: defaultSettings(NOW) },
        });
        if (!r.ok) throw new Error("applyParsedBackup failed");
      };
      results.push(once("bulk-insert-populate-applyParsedBackup", await timed(populate, 240_000)));

      const ctx = createRepoContext(db, { now: () => NOW, deviceId: "bench" });
      const repo = transactionsRepository(ctx);
      const txns = await db.transactions.toArray();
      const accounts = await db.accounts.toArray();
      const sampleAccount = accounts[0]!.id;
      const sampleCategory = (await db.categories.toArray())[0]!.id;
      const dates = txns.map((t) => t.localDate).sort();
      const firstDate = dates[0] ?? "2024-01-01";
      const lastDate = dates[dates.length - 1] ?? "2024-12-31";
      const endExclusive = addDays(lastDate, 1);

      extra["txCount"] = txns.length;
      extra["accounts"] = accounts.length;
      extra["events"] = await db.events.count();
      extra["recurringPayments"] = await db.recurringPayments.count();
      extra["recurringOccurrences"] = await db.recurringOccurrences.count();
      extra["investments"] = await db.investments.count();
      extra["investmentOccurrences"] = await db.investmentOccurrences.count();
      extra["emiInstallments"] = await db.emiInstallments.count();
      extra["loanInstallments"] = await db.loanInstallments.count();
      extra["splitAllocations"] = await db.splitAllocations.count();
      extra["people"] = await db.people.count();

      // paginated transaction retrieval
      // NOTE: app `listByDateRange` returns full range; app transaction list virtualizes UI; no app page-cursor API.
      results.push(
        await benchOp("paginated-first-page-50-listByDateRange+slice", () =>
          repo.listByDateRange(firstDate, endExclusive).then((a) => a.slice(0, 50)),
        ),
      );
      results.push(
        await benchOp("paginated-list-then-slice-50", async () => (await repo.list()).slice(0, 50)),
      );
      // native cursor paging retrieval (app does not expose; measured on same store for paginated-read scaling)
      results.push(
        await benchOp("list-orderBy-then-slice-50", async () => {
          const all: unknown[] = [];
          await db.transactions.orderBy("localDate").toArray();
          return all.slice(0, 50);
        }),
      );

      // date-range queries
      results.push(
        await benchOp("date-range-1-month", () =>
          repo.listByDateRange(monthStart(lastDate), addDays(monthStart(lastDate), 31)),
        ),
      );
      results.push(
        await benchOp("date-range-full", () => repo.listByDateRange(firstDate, endExclusive)),
      );

      // account + category filtering
      results.push(
        await benchOp("account-filter-listByAccount", () => repo.listByAccount(sampleAccount)),
      );
      results.push(
        await benchOp("category-filter-where-categoryId", () =>
          db.transactions.where("categoryId").equals(sampleCategory).toArray(),
        ),
      );

      // account balance reconstruction
      results.push(
        await benchOp("balance-reconstruction-recalculateBalances", () => recalculateBalances(db)),
      );
      results.push(
        await benchOp("apply+reverse-1k-loop", () => {
          const a: import("../src/domain/models/entities").Account = {
            id: "a",
            name: "a",
            type: "bank",
            balanceMinor: 0,
            createdAt: 0,
            updatedAt: 0,
            deviceId: "x",
          };
          let acc = a;
          for (let i = 0; i < 1000; i++) {
            acc = applyTransaction(acc, 100, "expense");
            acc = reverseTransaction(acc, 100, "expense");
          }
          return acc;
        }),
      );

      // monthly income/expense
      const period = {
        start: monthStart(firstDate),
        endExclusive: addDays(monthStart(lastDate), 31),
      };
      results.push(
        await benchOp("monthly-income-expense-flowTotals", () => flowTotals(txns, period)),
      );
      results.push(
        await benchOp("monthlyIncomeExpense-24mo", () =>
          monthlyIncomeExpense(txns, monthStart(firstDate), monthStart(lastDate)),
        ),
      );

      // category spending aggregation
      results.push(
        await benchOp("category-spending-categoryTotals", () => categoryTotals(txns, period)),
      );

      // net worth
      results.push(
        await benchOp("net-worth-netWorthBreakdown", async () =>
          netWorthBreakdown(await db.accounts.toArray()),
        ),
      );

      // derived event reconstruction
      results.push(
        await benchOp("events-rebuildEvents", () => rebuildEvents(ctx), { reps: REPS_HEAVY }),
      );
      results.push(await benchOp("events-collectEventDrafts", () => collectEventDrafts(ctx)));
      results.push(await benchOp("events-scanEventsDrift", () => scanEventsDrift(ctx)));

      // V2 backup export
      let backupJson = "";
      results.push(
        once(
          "v2-export",
          await timed(async () => {
            backupJson = await exportV2Backup(db, { now: NOW, deviceId: "bench" });
          }, 240_000),
        ),
      );
      const backupBytes = backupJson.length;
      extra["backupFileBytes"] = backupBytes;
      extra["backupFileKB"] = Math.round(backupBytes / 1024);
      extra["bytesPerTx"] = txns.length ? Math.round(backupBytes / txns.length) : 0;

      // V2 backup parsing + validation
      results.push(
        await benchOp("v2-parse-validate", () => {
          const r = parseV2Backup(JSON.parse(backupJson));
          if (!r.ok) throw new Error(r.error.message);
        }),
      );

      // V2 atomic backup restoration (fresh DB; single rw; no rollback)
      {
        const { db: rdb, name: rname } = await freshDb("bench-restore");
        results.push(
          once(
            "v2-atomic-restore",
            await timed(
              () =>
                restoreBackup(rdb, JSON.parse(backupJson), {
                  now: () => NOW,
                  deviceId: "bench",
                }).then((r) => {
                  if (!r.ok) throw new Error(r.error.message);
                }),
              240_000,
            ),
          ),
        );
        rdb.close();
        await deleteDatabase(rname);
      }

      // full integrity scanning
      results.push(
        await benchOp("integrity-scanAmounts", () => scanAmounts(db), { reps: REPS_HEAVY }),
      );
      results.push(
        await benchOp("integrity-scanOrphans", () => scanOrphans(db), { reps: 1, warmup: 0 }),
      );
      results.push(
        await benchOp("integrity-runIntegrityCheck", () => runIntegrityCheck(ctx), {
          reps: 1,
          warmup: 0,
        }),
      );

      const mem = process.memoryUsage();
      extra["rssMB"] = Math.round(mem.rss / 1e6);
      extra["heapUsedMB"] = Math.round(mem.heapUsed / 1e6);

      all.push({ size, results, extra });
      db.close();
      await deleteDatabase(name);
    }

    mkdirSync("docs", { recursive: true });
    const payload = {
      env,
      warmup: WARMUP,
      reps: REPS,
      repsHeavy: REPS_HEAVY,
      timeoutMs: TIMEOUT_MS,
      generatedAt: new Date().toISOString(),
      datasets: all,
    };
    writeFileSync("docs/_perf-node-fake-indexeddb.json", JSON.stringify(payload, null, 2));
    const lines: string[] = [];
    for (const d of all) {
      lines.push(
        `### ${d.size} transactions (fake-indexeddb, simulated; NOT actual browser)\n`,
        `extra: ${JSON.stringify(d.extra)}\n`,
        `| op | medianMs | minMs | maxMs | reps | incomplete |`,
        `|---|---|---|---|---|---|`,
      );
      for (const r of d.results)
        lines.push(
          `| ${r.op} | ${fmt(r.medianMs)} | ${fmt(r.minMs)} | ${fmt(r.maxMs)} | ${r.reps} | ${r.incomplete}${r.note ? " " + r.note : ""} |`,
        );
      lines.push("");
    }
    writeFileSync("docs/_perf-node-fake-indexeddb.md", lines.join("\n"));
  }, 600_000);
});
