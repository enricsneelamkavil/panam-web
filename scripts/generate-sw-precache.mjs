#!/usr/bin/env node
/** Generate the static shell index from the exported documents and their immediate assets. */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const out = fileURLToPath(new URL("../out/", import.meta.url));
const sw = resolve(out, "sw.js");
const manifest = resolve(out, "sw-precache.json");

function documents(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = resolve(dir, entry.name);
    if (entry.isDirectory())
      return entry.name.startsWith("_") || entry.name === "404" ? [] : documents(file);
    return entry.name === "index.html" || entry.name === "offline.html" ? [file] : [];
  });
}

const files = new Map();
for (const document of documents(out)) {
  const path = relative(out, document).split(sep).join("/");
  const html = readFileSync(document, "utf8");
  files.set("/" + path.replace(/(^|\/)index\.html$/, "$1"), html);
  for (const [, url] of html.matchAll(/(?:src|href)="(\/_next\/static\/[^"?#]+)"/g)) {
    if (!files.has(url)) files.set(url, readFileSync(resolve(out, "." + url)));
  }
}
for (const path of [
  "/manifest.webmanifest",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/icon-maskable-512.png",
  "/icon.svg",
  "/apple-icon.png",
])
  files.set(path, readFileSync(resolve(out, "." + path)));

const urls = [...files.keys()].sort();
const hash = createHash("sha256");
for (const url of urls) hash.update(url).update("\0").update(files.get(url)).update("\0");
const version = "panam-shell-" + hash.digest("hex").slice(0, 16);
const worker = readFileSync(sw, "utf8").replace(
  /^const SW_VERSION = "[^"]+";/m,
  `const SW_VERSION = "${version}";`,
);
writeFileSync(sw, worker);
writeFileSync(manifest, JSON.stringify({ version, urls }, null, 2) + "\n");
console.log(`Precached shell manifest: ${urls.length} entries (${version})`);
