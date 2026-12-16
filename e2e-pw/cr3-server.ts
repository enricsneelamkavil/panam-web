import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { basename, extname, join, resolve, sep } from "node:path";
import { promisify } from "node:util";
import type { createApi } from "../backend/index";

const exec = promisify(execFile);
const mime: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".woff2": "font/woff2",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
};

async function listen(server: Server) {
  await new Promise<void>((done, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", done);
  });
  return (server.address() as AddressInfo).port;
}

async function closeServer(server: Server) {
  server.closeAllConnections();
  await new Promise<void>((done, reject) =>
    server.close((error) => (error ? reject(error) : done())),
  );
}

export async function serveCr3Export(exportDir: string, options?: { google?: boolean }) {
  let root = resolve(exportDir);
  let offline = false;
  let api: Pick<ReturnType<typeof createApi>, "fetch" | "close"> | undefined;
  const pushes: { body: string; status: number }[] = [];
  let pushMode: "normal" | "hold" | "lose-once" = "normal";
  let heldPushes: { started: number; disconnected: number } | undefined;
  let lostRecoveryResponse: string | undefined;

  const server = createServer(async (req, res) => {
    if (offline) {
      req.socket.destroy();
      return;
    }
    const url = new URL(req.url ?? "/", origin);
    try {
      if (url.pathname.startsWith("/api/")) {
        const allowed =
          /^\/api\/(?:session|auth\/(?:sign-in\/anonymous|sign-out)|guest\/(?:recovery-code|recover)|workspace(?:\/status|\/migration\/.*)?|sync\/(?:pull|push))$/;
        const google =
          /^\/api\/(?:google\/link(?:\/cancel)?|integrations\/google\/callback|auth\/(?:sign-in\/social|callback\/google))$/;
        if (
          !api ||
          (!allowed.test(url.pathname) && !(options?.google && google.test(url.pathname)))
        ) {
          res.writeHead(404).end();
          return;
        }
        const isPush = url.pathname === "/api/sync/push";
        if (isPush && heldPushes) {
          const held = heldPushes;
          held.started += 1;
          res.once("close", () => {
            held.disconnected += 1;
          });
          return;
        }
        if (isPush && pushMode === "hold") {
          res.writeHead(503).end();
          return;
        }
        const headers = new Headers();
        for (const [name, value] of Object.entries(req.headers))
          if (typeof value === "string") headers.set(name, value);
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.from(chunk));
        const body = new Uint8Array(Buffer.concat(chunks));
        const response = await api.fetch(
          new Request(url, {
            headers,
            method: req.method ?? "GET",
            ...(body.length ? { body } : {}),
          }),
        );
        if (response.ok && url.pathname === lostRecoveryResponse) {
          lostRecoveryResponse = undefined;
          await response.body?.cancel();
          // Send an incomplete body so browsers cannot retry an apparently unused connection.
          res
            .writeHead(response.status, {
              "cache-control": "private, no-store",
              "content-type": "application/json",
            })
            .end("{");
          return;
        }
        if (isPush) {
          pushes.push({ body: new TextDecoder().decode(body), status: response.status });
          if (pushMode === "lose-once" && response.ok) {
            pushMode = "normal";
            req.socket.destroy();
            return;
          }
        }
        response.headers.forEach((value, key) => {
          if (key !== "set-cookie") res.setHeader(key, value);
        });
        if (response.headers.has("set-cookie"))
          res.setHeader("set-cookie", response.headers.getSetCookie());
        res.writeHead(response.status).end(Buffer.from(await response.arrayBuffer()));
        return;
      }
      const path = resolve(
        root,
        "." + decodeURIComponent(url.pathname),
        url.pathname.endsWith("/") ? "index.html" : "",
      );
      if (!path.startsWith(root + sep)) {
        res.writeHead(404).end();
        return;
      }
      const body = await readFile(path);
      res
        .writeHead(200, {
          "cache-control": "no-store",
          "content-type": mime[extname(path)] ?? "application/octet-stream",
        })
        .end(body);
    } catch (error) {
      if (!res.headersSent) {
        const missingFile = error instanceof Error && "code" in error && error.code === "ENOENT";
        res.writeHead(missingFile ? 404 : 500);
      }
      res.end();
    }
  });
  const origin = `http://localhost:${await listen(server)}`;

  return {
    origin,
    pushes,
    setOffline(value: boolean) {
      offline = value;
      if (value) server.closeAllConnections();
    },
    installApi(value: NonNullable<typeof api>) {
      api = value;
    },
    setPushMode(value: typeof pushMode) {
      pushMode = value;
    },
    loseRecoveryResponse(action: "recovery-code" | "recover") {
      lostRecoveryResponse = `/api/guest/${action}`;
    },
    holdPushes() {
      const held = { started: 0, disconnected: 0 };
      heldPushes = held;
      return {
        held,
        release: () => {
          heldPushes = undefined;
        },
      };
    },
    serveUpdate(updatePath: string) {
      root = resolve(updatePath);
    },
    async close() {
      await closeServer(server);
      await api?.close();
    },
  };
}

export type Cr3Server = Awaited<ReturnType<typeof serveCr3Export>>;

export async function makeUpdatedExport(exportDir: string, fixtureDir: string) {
  const out = join(fixtureDir, "out");
  const scripts = join(fixtureDir, "scripts");
  await mkdir(scripts, { recursive: true });
  await cp(exportDir, out, { recursive: true });
  const route = join(out, "today/index.html");
  const html = await readFile(route, "utf8");
  await writeFile(
    route,
    html.replace("</head>", '<meta name="panam-cr3-shell" content="updated"></head>'),
  );
  const generator = "scripts/generate-sw-precache.mjs";
  const fixtureGenerator = join(scripts, basename(generator));
  await cp(generator, fixtureGenerator);
  await exec(process.execPath, [fixtureGenerator]);
  return out;
}

export async function readManifest(exportDir: string) {
  return JSON.parse(await readFile(join(exportDir, "sw-precache.json"), "utf8")) as {
    version: string;
    urls: string[];
  };
}

export async function startCr3Database(directory: string, binDir: string, origin: string) {
  const { Client } = await import("pg");
  const { backendEnvironment } = await import("../backend/env");
  const { createApi } = await import("../backend/index");
  const listener = createServer();
  const port = await listen(listener);
  await closeServer(listener);
  const cluster = join(directory, "postgres");
  const pgCtl = join(binDir, "pg_ctl");
  await mkdir(directory, { recursive: true });
  await exec(join(binDir, "initdb"), [
    "-D",
    cluster,
    "--auth=trust",
    "--username=cr3_operator",
    "--locale=C",
    "--encoding=UTF8",
  ]);
  await exec(pgCtl, [
    "-D",
    cluster,
    "-l",
    join(directory, "postgres.log"),
    "-o",
    `-h 127.0.0.1 -p ${port} -c unix_socket_directories=`,
    "-w",
    "start",
  ]);

  const stop = () => exec(pgCtl, ["-D", cluster, "-m", "fast", "-w", "stop"]);
  const database = "panam_b1_cr3";
  const connection = (role: string, db = database) =>
    `postgresql://${role}@127.0.0.1:${port}/${db}`;
  try {
    const operator = new Client({ connectionString: connection("cr3_operator", "postgres") });
    try {
      await operator.connect();
      await operator.query("CREATE DATABASE panam_b1_cr3");
    } finally {
      await operator.end();
    }
    await exec(process.execPath, ["backend/migrate.mjs"], {
      env: {
        NODE_ENV: "test",
        PANAM_B1_DATABASE: database,
        DATABASE_URL_UNPOOLED: connection("cr3_operator"),
      },
    });
    const setup = new Client({ connectionString: connection("cr3_operator") });
    try {
      await setup.connect();
      await setup.query(`
        CREATE ROLE panam_b1_app LOGIN IN ROLE panam_app;
        CREATE ROLE panam_b1_auth LOGIN IN ROLE panam_auth;
        CREATE ROLE panam_b1_vault LOGIN IN ROLE panam_vault;
      `);
    } finally {
      await setup.end();
    }
    const key = () => randomBytes(32).toString("base64url");
    const api = createApi(
      backendEnvironment({
        APP_ORIGIN: origin,
        BETTER_AUTH_URL: origin,
        BETTER_AUTH_SECRET: key(),
        GOOGLE_CLIENT_ID: "synthetic-cr3",
        GOOGLE_CLIENT_SECRET: "synthetic-cr3",
        GUEST_RECOVERY_HMAC_KEY: key(),
        PANAM_DATABASE_URL: connection("panam_b1_app"),
        AUTH_DATABASE_URL: connection("panam_b1_auth"),
        VAULT_DATABASE_URL: connection("panam_b1_vault"),
        AWS_ENDPOINT_URL_S3: "http://127.0.0.1:1",
        AWS_REGION: "us-east-1",
        AWS_ACCESS_KEY_ID: "synthetic-cr3",
        AWS_SECRET_ACCESS_KEY: "synthetic-cr3",
        PANAM_PRIVATE_BUCKET: "synthetic-cr3",
        PANAM_GMAIL_VERIFICATION: "locked",
        VAULT_ACTIVE_KEY_ID: "cr3",
        VAULT_KEYS_JSON: JSON.stringify({ cr3: key() }),
      }),
    );
    async function expireSession(ownerId: string) {
      const client = new Client({ connectionString: connection("panam_b1_auth") });
      try {
        await client.connect();
        const expired = await client.query(
          `UPDATE public.session SET "expiresAt" = now()
           WHERE "userId" = (SELECT auth_user_id FROM panam.owner_identities
                             WHERE owner_id = $1 AND disabled_at IS NULL)`,
          [ownerId],
        );
        if (expired.rowCount !== 1) throw new Error("Expected one active CR3 fixture session.");
      } finally {
        await client.end();
      }
    }
    return { api, expireSession, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}
