#!/usr/bin/env node
/**
 * Verify that references in ACTIVE documentation resolve inside this repository.
 *
 * Scope: README.md, AGENTS.md, docs/*.md (NOT docs/archive/**), src/**\/README.md.
 * Historical docs under docs/archive are retained history, not active references.
 *
 * Checked: markdown links/images; backticked repo-relative paths (`docs/…`, `src/…`,
 * `public/…`, `e2e/…`, `scripts/…`, `archive/…`, `@/…`→src, leading `.`, `/`, `../`,
 * containing `/` + known extension); `*.md`. Skips fenced code blocks, URLs, section
 * refs (`§`, `D-`, `G-`, `Q-`, `X-`, `L-`, `F-`, `W-`, `B-`), known npm packages,
 * runtime artifact names (`panam_backup.json`), and `@/alias` globs. `#frag`/`?query`/
 * `:line`/trailing `*`/`…` stripped. `@/`→`src/`. Forbidden external roots flagged.
 * Exit 1 if any active-doc reference cannot be resolved in-repo.
 */
import { readdirSync, readFileSync, statSync, existsSync } from "node:fs";
import { join, dirname, resolve, relative } from "node:path";

const ROOT = resolve(process.cwd());
const EXTS = [
  ".md",
  ".ts",
  ".tsx",
  ".js",
  ".mjs",
  ".cjs",
  ".json",
  ".png",
  ".svg",
  ".webmanifest",
  ".css",
  ".sql",
  ".swift",
  ".sh",
  ".txt",
  ".yaml",
  ".yml",
  ".pdf",
  ".ico",
];
const PKG_PREFIXES = [
  "@serwist",
  "@radix",
  "@vitest",
  "@testing",
  "@tailwind",
  "@types",
  "@playwright",
  "@hookform",
  "@axe",
  "next/",
  "react",
  "dexie",
  "zustand",
  "zod",
  "recharts",
  "lucide",
  "tailwind",
  "eslint",
  "vitest",
  "playwright",
  "fast-check",
  "fake-indexeddb",
  "clsx",
  "prettier",
  "typescript",
  "jsdom",
  "shadcn",
  "dompurify",
  "tesseract.js",
  "pdfjs-dist",
  "sonner",
  "cmdk",
  "@hookform",
  "class-variance-authority",
  "tailwind-merge",
];
const ARTIFACTS = new Set(["panam_backup.json", "manifest.webmanifest", "next-env.d.ts"]);
const IGNORED_ARTIFACT_PREFIXES = [".vercel/", "out/"];
const FORBID_ROOTS = [
  "migration-docs",
  "web-app",
  "Panam/",
  "Panam-Web",
  "Application-Migration",
  "Downloads/",
  "/Users/",
  "ios-source",
];

function walk(dir, acc = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    // Hidden directories (.git, .next, .vercel embedded deployment checkouts)
    // and the known embedded integration worktree are stale untracked copies;
    // they must never satisfy an active-doc reference.
    if (
      e.name.startsWith(".") ||
      e.name === "node_modules" ||
      e.name === "out" ||
      e.name === "cl11-m02-integration-worktree"
    )
      continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, acc);
    else acc.push(p);
  }
  return acc;
}

const activeDocs = [];
for (const f of [join(ROOT, "README.md"), join(ROOT, "AGENTS.md")])
  if (existsSync(f)) activeDocs.push(f);
if (existsSync(join(ROOT, "docs"))) {
  for (const f of walk(join(ROOT, "docs"))) {
    const rel = relative(ROOT, f);
    if (f.endsWith(".md") && !rel.startsWith("docs/archive/") && !rel.startsWith("docs\\archive\\"))
      activeDocs.push(f);
  }
}
if (existsSync(join(ROOT, "src")))
  for (const f of walk(join(ROOT, "src"))) if (f.endsWith("README.md")) activeDocs.push(f);

let _repoFiles = null;
const repoFiles = () => (_repoFiles ??= walk(ROOT).map((f) => relative(ROOT, f)));

function stripSuffix(t0) {
  let x = t0.trim().replace(/[.,;:!?)\]'"]+$/g, "");
  const hash = x.indexOf("#");
  if (hash >= 0) x = x.slice(0, hash);
  const q = x.indexOf("?");
  if (q >= 0) x = x.slice(0, q);
  x = x.replace(/:\d+(-\d+)?$/, "");
  x = x
    .replace(/[/*…]+$/g, "")
    .replace(/\.\.\.$/g, "")
    .replace(/\/+$/g, "");
  return x;
}

function looksLikePath(raw) {
  let t = raw.trim();
  if (!t || /^(https?:|mailto:|tel:|data:|#)/i.test(t) || t.includes(" ")) return false;
  if (/^(§|D-|G-|Q-|X-|L-|F-|W-|B-|A-\d)/.test(t)) return false;
  if (/^\d+$/.test(t)) return false;
  if (ARTIFACTS.has(t)) return false;
  const noLead = t.replace(/^@\//, "src/");
  if (PKG_PREFIXES.some((p) => t === p || t.startsWith(p + "/") || t === p.replace(/\/$/, "")))
    return false;
  if (t.endsWith(".md")) return true;
  const hasSlash = noLead.includes("/");
  const hasKnownExt = EXTS.some((e) => noLead.endsWith(e));
  if (
    noLead.startsWith("docs/") ||
    noLead.startsWith("src/") ||
    noLead.startsWith("public/") ||
    noLead.startsWith("e2e/") ||
    noLead.startsWith("scripts/") ||
    noLead.startsWith("archive/") ||
    noLead.startsWith("migration-docs/") ||
    noLead.startsWith("web-app/") ||
    noLead.startsWith("Panam/") ||
    noLead.startsWith("Application-Migration/") ||
    noLead.startsWith("Downloads/") ||
    noLead.startsWith("/Users/")
  )
    return true;
  if (noLead.startsWith(".") && hasKnownExt) return true;
  if (noLead.startsWith("../")) return true;
  if (hasSlash && hasKnownExt) return true;
  if (
    [
      "README.md",
      "AGENTS.md",
      "package.json",
      "package-lock.json",
      "tsconfig.json",
      "next.config.ts",
      "eslint.config.mjs",
      ".nvmrc",
      ".env.example",
      "components.json",
      "vitest.config.ts",
      "vitest.setup.ts",
      "playwright.config.ts",
    ].includes(t)
  )
    return true;
  return false;
}

function isIgnoredArtifactReference(target) {
  if (!IGNORED_ARTIFACT_PREFIXES.some((prefix) => target.startsWith(prefix))) return false;
  const normalized = resolve(ROOT, target);
  const rel = relative(ROOT, normalized);
  // Git-ignored build/deployment outputs are evidence references, not tracked
  // deliverables; documentation validity must not depend on a prior build.
  return (
    rel === ".vercel" ||
    rel.startsWith(".vercel/") ||
    rel === "out" ||
    rel.startsWith("out/")
  );
}

function resolveTarget(fromFile, raw) {
  let t = stripSuffix(raw);
  if (!t) return { ok: true };
  // forbidden externals: migration workspace / original repo
  for (const f of FORBID_ROOTS)
    if (t === f || t.startsWith(f) || t.includes(f + "/") || t.includes(f + "\\"))
      return { ok: false, target: t, note: "external/forbidden reference" };
  if (t.startsWith("@/")) t = "src/" + t.slice(2);
  // Historical active docs cite git-ignored deployment helpers/output. They are
  // evidence references, not tracked deliverables; all other paths stay strict.
  if (isIgnoredArtifactReference(t)) return { ok: true, ignoredArtifact: true };
  const candidates = [];
  if (t.startsWith("/")) candidates.push(join(ROOT, t));
  else {
    candidates.push(resolve(dirname(fromFile), t));
    candidates.push(resolve(ROOT, t));
  }
  if (t.startsWith("archive/")) {
    candidates.push(resolve(ROOT, "docs", t));
  }
  if (t.startsWith("docs/")) candidates.push(resolve(ROOT, t));
  for (const c of candidates) {
    if (existsSync(c)) return { ok: true };
    try {
      if (statSync(c).isDirectory()) return { ok: true };
    } catch {}
  }
  const base = t.split("/").pop();
  if (base && !base.includes("*") && repoFiles().some((f) => f === base || f.endsWith("/" + base)))
    return { ok: true };
  return { ok: false, target: t };
}

const problems = [];
const mdLink = /\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
const backtick = /`([^`]+)`/g;

for (const file of activeDocs) {
  const rel = relative(ROOT, file);
  const raw = readFileSync(file, "utf8");
  // blank out fenced code blocks
  const text = raw.replace(/```[\s\S]*?```/g, (m) => m.replace(/[^\n]/g, " "));
  let m;
  mdLink.lastIndex = 0;
  while ((m = mdLink.exec(text))) {
    const t = m[1];
    if (/^(https?:|mailto:|tel:|#|data:)/i.test(t)) continue;
    const r = resolveTarget(file, t);
    if (!r.ok) problems.push(`${rel}: markdown link -> ${t}${r.note ? " (" + r.note + ")" : ""}`);
  }
  backtick.lastIndex = 0;
  while ((m = backtick.exec(text))) {
    if (!looksLikePath(m[1])) continue;
    const r = resolveTarget(file, m[1]);
    if (!r.ok) problems.push(`${rel}: \`${m[1]}\`${r.note ? " (" + r.note + ")" : ""}`);
  }
}

const FORBIDDEN_SCAN = [
  "/Users/286013/Downloads/Panam",
  "migration-docs/",
  "../migration-docs",
  "Application-Migration/",
  "ios-source/",
  "/Users/286013/Application-Migration",
  "/Users/286013/Downloads",
];
for (const file of activeDocs) {
  const rel = relative(ROOT, file);
  const text = readFileSync(file, "utf8");
  for (const bad of FORBIDDEN_SCAN)
    if (text.includes(bad)) problems.push(`${rel}: forbidden external reference '${bad}'`);
}

if (problems.length) {
  console.error("UNRESOLVED ACTIVE-DOC REFERENCES:\n" + problems.sort().join("\n"));
  console.error(`\n${problems.length} problem(s) across ${activeDocs.length} active documents.`);
  process.exit(1);
}
console.log(`OK: all active-doc references resolve (${activeDocs.length} documents scanned).`);
