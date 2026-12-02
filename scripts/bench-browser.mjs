/**
 * Checkpoint 2C — actual-browser IndexedDB benchmark (Playwright).
 *
 * ACTUAL BROWSER (Chromium + WebKit where feasible), NOT simulated. Runs
 * native IndexedDB inside the page via `page.evaluate` on a separate
 * `panam-bench` database. No app UI added. Requires `npm run build` first
 * (serves `out/` static export). Bounded timeouts; incomplete recorded.
 *
 * Reports separately from `npm run bench` (Node + fake-indexeddb).
 */
import { chromium, webkit } from "playwright";
import { spawn } from "node:child_process";
import { writeFileSync, mkdirSync } from "node:fs";

const PORT = 3101;
const BASE = `http://127.0.0.1:${PORT}/today/`;
const SIZES = [1_000, 10_000, 50_000, 100_000];
const WARMUP = 1;
const REPS = 5;
const REPS_HEAVY = 3;
const TIMEOUT_MS = 240_000;

function fmt(n) {
  return n === null || n === undefined ? "n/a" : Number(n).toFixed(2);
}

/** Deterministic synthetic integer-paise transactions (mirrors bench/generate). */
function makeTxs(size) {
  let a = (0xc0ffee ^ size) >>> 0;
  const rnd = () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const types = [
    "expense",
    "income",
    "selfTransfer",
    "cashWithdrawal",
    "refund",
    "interest",
    "dividend",
    "taxAndFee",
    "adjustment",
  ];
  const cats = Array.from({ length: 20 }, (_, i) => `cat-${i}`);
  const accs = [
    "acc-bank",
    "acc-savings",
    "acc-cash",
    "acc-wallet",
    "acc-card-0",
    "acc-card-1",
    "acc-card-2",
  ];
  const base = Date.UTC(2024, 0, 1);
  const span = 365 * 2 * 86400000;
  const rows = [];
  for (let i = 0; i < size; i++) {
    const type = types[Math.floor(rnd() * types.length)];
    const occurredAt = base + Math.floor(rnd() * span);
    const d = new Date(occurredAt + 5.5 * 3600000).toISOString().slice(0, 10);
    const amountMinor =
      type === "adjustment"
        ? (rnd() < 0.5 ? -1 : 1) * Math.floor(rnd() * 500000 + 100)
        : Math.floor(rnd() * 500000 + 100);
    const isTransfer = type === "selfTransfer" || type === "cashWithdrawal";
    rows.push({
      id: "tx-" + String(i).padStart(7, "0"),
      amountMinor,
      occurredAt,
      localDate: d,
      note: "synthetic",
      type,
      accountId: accs[Math.floor(rnd() * accs.length)],
      ...(isTransfer ? { toAccountId: accs[0] } : {}),
      ...(type === "expense" || type === "income" || type === "taxAndFee"
        ? { categoryId: cats[Math.floor(rnd() * cats.length)] }
        : {}),
      isSplit: false,
      isLendingRepayment: false,
      isCardPaymentSettlement: false,
      createdAt: base,
      updatedAt: base,
      deviceId: "bench",
    });
  }
  return rows;
}

async function main() {
  const server = spawn("python3", ["-m", "http.server", String(PORT), "--directory", "out"], {
    stdio: "ignore",
  });
  await new Promise((r) => setTimeout(r, 1500));
  const browserResults = [];
  const browserInfo = {};
  try {
    for (const [name, launch] of [
      ["chromium", () => chromium.launch()],
      ["webkit", () => webkit.launch()],
    ]) {
      let browser;
      try {
        browser = await launch();
      } catch (e) {
        browserInfo[name] = "unavailable: " + (e?.message ?? String(e));
        continue;
      }
      browserInfo[name] = browser.version();
      const page = await browser.newPage();
      await page.goto(BASE, { timeout: 30_000 });
      await page.waitForLoadState("domcontentloaded");
      for (const size of SIZES) {
        const rows = makeTxs(size);
        const res = await page.evaluate(
          async ({ rows, size, WARMUP, REPS, REPS_HEAVY, TIMEOUT_MS }) => {
            const out = { size, ops: [], extra: {} };
            const DB = "panam-bench";
            function once(v) {
              return { medianMs: v, minMs: v, maxMs: v, reps: 1, incomplete: 0 };
            }
            function median(nums) {
              if (!nums.length) return null;
              const s = [...nums].sort((a, b) => a - b);
              const m = Math.floor(s.length / 2);
              return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
            }
            async function timed(fn, timeoutMs) {
              const t0 = performance.now();
              let timer;
              try {
                await Promise.race([
                  Promise.resolve(fn()),
                  new Promise((_, rej) => {
                    timer = setTimeout(() => rej(new Error("benchmark-timeout")), timeoutMs);
                  }),
                ]);
                return { ms: performance.now() - t0, ok: true };
              } catch (e) {
                return { ms: performance.now() - t0, ok: false, note: String(e?.message ?? e) };
              } finally {
                if (timer) clearTimeout(timer);
              }
            }
            async function bench(op, fn, reps, warmup, timeoutMs) {
              for (let i = 0; i < warmup; i++) await timed(fn, timeoutMs);
              const s = [];
              for (let i = 0; i < reps; i++) s.push(await timed(fn, timeoutMs));
              const oks = s.filter((x) => x.ok).map((x) => x.ms);
              return {
                op,
                medianMs: median(oks),
                minMs: oks.length ? Math.min(...oks) : null,
                maxMs: oks.length ? Math.max(...oks) : null,
                reps,
                incomplete: s.filter((x) => !x.ok).length,
              };
            }
            const req = (r) =>
              new Promise((res, rej) => {
                r.onsuccess = () => res(r.result);
                r.onerror = () => rej(r.error);
              });
            await new Promise((res) => {
              const d = indexedDB.deleteDatabase(DB);
              d.onsuccess = () => res();
              d.onerror = () => res();
            });
            // database init
            {
              let initSamples = [];
              for (let i = 0; i < REPS_HEAVY; i++) {
                const tt0 = performance.now();
                await new Promise((res) => {
                  const o = indexedDB.open(DB + "_init" + i + "_" + Math.random(), 1);
                  o.onupgradeneeded = () => o.result.createObjectStore("t", { keyPath: "id" });
                  o.onsuccess = () => {
                    o.result.close();
                    res();
                  };
                });
                initSamples.push(performance.now() - tt0);
              }
              out.ops.push({
                op: "database-init",
                medianMs: median(initSamples),
                minMs: Math.min(...initSamples),
                maxMs: Math.max(...initSamples),
                reps: initSamples.length,
                incomplete: 0,
              });
            }
            // open + create schema
            await new Promise((res, rej) => {
              const o = indexedDB.open(DB, 1);
              o.onupgradeneeded = () => {
                const db = o.result;
                const store = db.createObjectStore("transactions", { keyPath: "id" });
                store.createIndex("localDate", "localDate");
                store.createIndex("accountId", "accountId");
                store.createIndex("categoryId", "categoryId");
                store.createIndex("type", "type");
              };
              o.onsuccess = () => res();
              o.onerror = () => rej(o.error);
            });
            async function withDb(fn) {
              const db = await new Promise((res, rej) => {
                const o = indexedDB.open(DB);
                o.onsuccess = () => res(o.result);
                o.onerror = () => rej(o.error);
              });
              try {
                return await fn(db);
              } finally {
                db.close();
              }
            }
            // bulk insertion (single readwrite transaction; batched)
            async function bulkInsert(db, rows) {
              return new Promise((res, rej) => {
                const tx = db.transaction("transactions", "readwrite");
                const store = tx.objectStore("transactions");
                for (const r of rows) store.put(r);
                tx.oncomplete = () => res();
                tx.onerror = () => rej(tx.error);
              });
            }
            // warm
            await withDb(async (db) => {
              await req(
                db.transaction("transactions", "readwrite").objectStore("transactions").clear(),
              );
            });
            const ins = await timed(() => withDb((db) => bulkInsert(db, rows)), TIMEOUT_MS);
            out.ops.push(once(ins.ms));
            out.ops[out.ops.length - 1].op = "bulk-insert";
            out.ops[out.ops.length - 1].incomplete = ins.ok ? 0 : 1;
            out.extra.txCount = await withDb((db) =>
              req(db.transaction("transactions", "readonly").objectStore("transactions").count()),
            );
            const firstDate = rows.map((r) => r.localDate).sort()[0] ?? "2024-01-01";
            const lastDate =
              rows
                .map((r) => r.localDate)
                .sort()
                .slice(-1)[0] ?? "2024-12-31";
            const nextDay = (d) => {
              const x = new Date(d + "T00:00:00Z");
              x.setUTCDate(x.getUTCDate() + 1);
              return x.toISOString().slice(0, 10);
            };
            // paginated retrieval (native cursor page-50 + getAll)
            out.ops.push(
              await bench(
                "paginated-cursor-50",
                () =>
                  withDb(
                    (db) =>
                      new Promise((res, rej) => {
                        const out = [];
                        const tx = db.transaction("transactions", "readonly");
                        const cur = tx.objectStore("transactions").index("localDate").openCursor();
                        cur.onsuccess = () => {
                          const c = cur.result;
                          if (c && out.length < 50) {
                            out.push(c.value);
                            c.continue();
                          } else res(out);
                        };
                        cur.onerror = () => rej(cur.error);
                      }),
                  ),
                REPS,
                WARMUP,
                TIMEOUT_MS,
              ),
            );
            out.ops.push(
              await bench(
                "paginated-getAll-then-slice-50",
                () =>
                  withDb(async (db) => {
                    const all = await req(
                      db
                        .transaction("transactions", "readonly")
                        .objectStore("transactions")
                        .getAll(),
                    );
                    return all.slice(0, 50);
                  }),
                REPS,
                WARMUP,
                TIMEOUT_MS,
              ),
            );
            // date-range (IDBKeyRange.bound on localDate index + getAll)
            out.ops.push(
              await bench(
                "date-range-1-month",
                () =>
                  withDb((db) =>
                    req(
                      db
                        .transaction("transactions", "readonly")
                        .objectStore("transactions")
                        .index("localDate")
                        .getAll(
                          IDBKeyRange.bound(
                            firstDate.slice(0, 8) + "01",
                            nextDay(firstDate.slice(0, 8) + "01"),
                          ),
                        ),
                    ),
                  ),
                REPS,
                WARMUP,
                TIMEOUT_MS,
              ),
            );
            out.ops.push(
              await bench(
                "date-range-full",
                () =>
                  withDb((db) =>
                    req(
                      db
                        .transaction("transactions", "readonly")
                        .objectStore("transactions")
                        .index("localDate")
                        .getAll(IDBKeyRange.bound(firstDate, nextDay(lastDate))),
                    ),
                  ),
                REPS,
                WARMUP,
                TIMEOUT_MS,
              ),
            );
            // account + category filtering (index getAll)
            out.ops.push(
              await bench(
                "account-filter",
                () =>
                  withDb((db) =>
                    req(
                      db
                        .transaction("transactions", "readonly")
                        .objectStore("transactions")
                        .index("accountId")
                        .getAll("acc-bank"),
                    ),
                  ),
                REPS,
                WARMUP,
                TIMEOUT_MS,
              ),
            );
            out.ops.push(
              await bench(
                "category-filter",
                () =>
                  withDb((db) =>
                    req(
                      db
                        .transaction("transactions", "readonly")
                        .objectStore("transactions")
                        .index("categoryId")
                        .getAll("cat-0"),
                    ),
                  ),
                REPS,
                WARMUP,
                TIMEOUT_MS,
              ),
            );
            // storage estimate
            try {
              const est = await navigator.storage?.estimate?.();
              out.extra.storageUsageBytes = est?.usage ?? "n/a";
              out.extra.storageQuotaBytes = est?.quota ?? "n/a";
              out.extra.persisted = (await navigator.storage?.persisted?.()) ?? "n/a";
            } catch {
              out.extra.storageEstimate = "unavailable";
            }
            out.extra.userAgent = navigator.userAgent;
            return out;
          },
          { rows, size, WARMUP, REPS, REPS_HEAVY, TIMEOUT_MS },
        );
        browserResults.push({ browser: name, ...res });
      }
      await browser.close();
    }
  } finally {
    server.kill();
  }

  mkdirSync("docs", { recursive: true });
  const payload = {
    actualBrowser: true,
    browserInfo,
    warmup: WARMUP,
    reps: REPS,
    repsHeavy: REPS_HEAVY,
    timeoutMs: TIMEOUT_MS,
    generatedAt: new Date().toISOString(),
    results: browserResults,
    note: "ACTUAL BROWSER native IndexedDB (Playwright); NOT simulated. App-domain ops measured separately in npm run bench.",
  };
  writeFileSync("docs/_perf-browser.json", JSON.stringify(payload, null, 2));
  const lines = [];
  for (const r of browserResults) {
    lines.push(
      `### ${r.browser} — ${r.size} transactions (ACTUAL BROWSER native IndexedDB; NOT simulated)\n`,
      `extra: ${JSON.stringify(r.extra)}\n`,
      `| op | medianMs | minMs | maxMs | reps | incomplete |`,
      `|---|---|---|---|---|---|`,
    );
    for (const op of r.ops)
      lines.push(
        `| ${op.op} | ${fmt(op.medianMs)} | ${fmt(op.minMs)} | ${fmt(op.maxMs)} | ${op.reps} | ${op.incomplete} |`,
      );
    lines.push("");
  }
  writeFileSync("docs/_perf-browser.md", lines.join("\n"));
  console.log(
    "browser benchmarks written: docs/_perf-browser.{json,md}",
    JSON.stringify(browserInfo),
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
