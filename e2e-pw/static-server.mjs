/**
 * Static file server for Playwright E2E runs (FR6.2).
 *
 * Serves the exported static site (`out/`) with behaviour equivalent to the
 * previous `python3 -m http.server` webServer: directory URLs resolve to
 * `index.html`, directory paths without a trailing slash redirect, missing
 * paths return 404, and HEAD is supported. It exists because the Python
 * server was the shared contention point of parallel runs (thread per
 * connection, no explicit cache headers, noisy aborted-request tracebacks).
 *
 * Determinism notes:
 * - `/_next/static/` is content-hashed, so it is served `immutable`, exactly
 *   like production static hosting. Everything else is `no-cache`, which
 *   replaces the Python server's implicit heuristic caching (based on file
 *   mtimes) with an explicit, repeatable contract.
 * - Aborted responses (browsers cancel superseded Next.js RSC requests during
 *   navigation) are expected and handled quietly.
 */
import { createServer } from "node:http";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(fileURLToPath(new URL("../out/", import.meta.url)));
const HOST = "127.0.0.1";
const PORT = Number(process.env.PANAM_E2E_PORT ?? 3100);

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".wasm": "application/wasm",
  ".map": "application/json; charset=utf-8",
};

function contentHeaders(filePath) {
  const headers = { "Content-Type": MIME[path.extname(filePath)] ?? "application/octet-stream" };
  headers["Cache-Control"] = filePath.includes(`${path.sep}_next${path.sep}static`)
    ? "public, max-age=31536000, immutable"
    : "no-cache";
  return headers;
}

function safeJoin(urlPath) {
  // Decode, strip the query string, and reject escapes outside `out/`.
  const clean = decodeURIComponent(urlPath.split("?")[0]);
  const resolved = path.resolve(path.join(ROOT, clean));
  if (resolved !== ROOT && !resolved.startsWith(ROOT + path.sep)) return null;
  return resolved;
}

const server = createServer(async (req, res) => {
  try {
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, { Allow: "GET, HEAD" }).end();
      return;
    }
    let filePath = safeJoin(req.url ?? "/");
    if (!filePath) {
      res.writeHead(403).end();
      return;
    }
    let info = await stat(filePath).catch(() => null);
    const [urlPath, query] = (req.url ?? "/").split("?", 2);
    if (info?.isDirectory() && !urlPath.endsWith("/")) {
      // Same directory redirect as the previous Python webServer.
      const search = query === undefined ? "" : `?${query}`;
      res.writeHead(301, { Location: `${encodeURI(urlPath)}/${search}` }).end();
      return;
    }
    if (info?.isDirectory()) filePath = path.join(filePath, "index.html");
    info = await stat(filePath).catch(() => null);
    if (!info?.isFile()) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }).end("404 not found");
      return;
    }
    res.writeHead(200, { ...contentHeaders(filePath), "Content-Length": info.size });
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    const stream = createReadStream(filePath);
    stream.on("error", () => {
      // The request may already be gone; nothing further to send.
      res.destroy();
    });
    stream.pipe(res);
  } catch {
    res.destroy();
  }
});

server.keepAliveTimeout = 5_000;
server.requestTimeout = 30_000;
server.listen(PORT, HOST, () => {
  process.stdout.write(`Static E2E server: http://${HOST}:${PORT}/ (root: ${ROOT})\n`);
});
