#!/usr/bin/env node
/**
 * Generate `out/sw-precache.json` for `public/sw.js` after static export.
 * No dependencies. Only application shell/assets are listed; no IndexedDB,
 * financial data, OAuth tokens, API responses, or external URLs are included.
 */
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

const outDir = new URL("../out/", import.meta.url).pathname;
const swPath = new URL("../out/sw.js", import.meta.url).pathname;
const manifestPath = new URL("../out/sw-precache.json", import.meta.url).pathname;

const EXCLUDE = new Set(["sw-precache.json"]);
const CACHE_EXTENSIONS = new Set([
  ".html",
  ".js",
  ".css",
  ".json",
  ".webmanifest",
  ".png",
  ".svg",
  ".txt",
]);

function walk(dir) {
  const results = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) results.push(...walk(full));
    else results.push(full);
  }
  return results;
}

function toUrl(file) {
  let rel = relative(outDir, file).split(sep).join("/");
  if (rel.endsWith("/index.html")) rel = rel.slice(0, -"index.html".length);
  else if (rel === "index.html") rel = "";
  // Preserve `.html` for non-index static pages such as `offline.html`.
  return "/" + rel;
}

const files = walk(outDir)
  .filter((file) => !EXCLUDE.has(file.slice(outDir.length).replace(/^\//, "")))
  .filter((file) => {
    const name = file.slice(file.lastIndexOf("/") + 1);
    if (name === "sw.js" || name === "sw-precache.json") return true;
    const dot = name.lastIndexOf(".");
    const ext = dot === -1 ? "" : name.slice(dot);
    return CACHE_EXTENSIONS.has(ext);
  })
  .filter((file) => {
    // `statSync` verifies generated file exists before listing it.
    statSync(file);
    return true;
  });

const urls = new Set([
  "/",
  "/offline.html",
  "/manifest.webmanifest",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/icon-maskable-512.png",
]);
for (const file of files) {
  const url = toUrl(file);
  // OCR/PDF engines are route-lazy and are not app-shell precache.
  if (url.startsWith("/ocr/") || url === "/pdf.worker.min.mjs" || url === "/ocr-worker.min.js") continue;
  urls.add(url);
}

let version = "panam-shell-v1";
try {
  const sw = readFileSync(swPath, "utf8");
  version = sw.match(/const SW_VERSION = "([^"]+)"/)?.[1] ?? version;
} catch {
  /* keep default */
}

mkdirSync(outDir, { recursive: true });
writeFileSync(manifestPath, JSON.stringify({ version, urls: [...urls].sort() }, null, 2) + "\n");
