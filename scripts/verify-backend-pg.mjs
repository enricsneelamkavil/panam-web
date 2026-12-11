#!/usr/bin/env node
/**
 * FR6.3 — Backend verification on a disposable local PostgreSQL cluster.
 *
 * Purpose
 *   Runs the full backend suite (`backend/*.test.ts`) against a fresh trust-auth
 *   PostgreSQL cluster bound to 127.0.0.1 inside a temporary directory, applying
 *   migrations `backend/migrations/*.sql` and the three scoped runtime roles,
 *   then stops the server and deletes the directory. Serial execution follows
 *   the documented SI1.1 finding (parallel file runs share stale database state).
 *
 * Prerequisites
 *   - Pinned Node 24.15.0 with dependencies installed (`npm ci`).
 *   - Local PostgreSQL server binaries (`initdb` + `pg_ctl`), resolved from
 *     `PANAM_VERIFY_PG_BIN` or common Homebrew/Postgres.app locations.
 *   - No hosted service, no private credential: hosted-gated suites stay
 *     skipped and are reported as such.
 *
 * Usage
 *   npm run verify:backend
 *   PANAM_VERIFY_PG_BIN=/path/to/postgresql/bin npm run verify:backend
 *
 * Limitations
 *   This run exercises local backend logic only. Environment-gated suites that
 *   require the isolated Neon project, object storage or Gmail liveness remain
 *   skipped, so a passing run is NOT full backend acceptance (see
 *   `docs/14-known-issues.md` §S1.2 / §CR6 for the hosted gates).
 */

import { spawn } from "node:child_process";
import { readdirSync, existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import os from "node:os";
import net from "node:net";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const exec = promisify(execFile);
const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const label = "[verify-backend]";

const databaseName = "panam_b1_b41";
const operatorRole = "panam_verify_operator";
// Environment gates that must stay unset: their suites need the isolated Neon
// project, S3 or Gmail liveness and are reported as skipped, never run here.
const hostedGates = [
  "PANAM_B21_LIVE_TEST",
  "PANAM_B22_LIVE_TEST",
  "PANAM_B23_LIVE_TEST",
  "PANAM_B23_BROWSER_TEST",
  "PANAM_B2_ROLLBACK_TEST",
  "PANAM_B3_TEST",
  "PANAM_S3_TEST_URL",
  "NEON_BRANCH_ID",
  "DATABASE_URL_UNPOOLED",
];
const localGates = [
  "PANAM_B1_TEST_DATABASE",
  "PANAM_B41_TEST_URL",
  "PANAM_B431_TEST_URL",
  "PANAM_B42_TEST_URL",
  "PANAM_B43_TEST_URL",
  "PANAM_B44_TEST_URL",
  "PANAM_B51_TEST_URL",
];

const log = (...parts) => console.log(label, ...parts);

function pgBinDir() {
  const candidates = [];
  if (process.env.PANAM_VERIFY_PG_BIN) candidates.push(process.env.PANAM_VERIFY_PG_BIN);
  for (const version of ["18", "17", "16", "15"]) {
    candidates.push(`/opt/homebrew/opt/postgresql@${version}/bin`);
    candidates.push(`/usr/local/opt/postgresql@${version}/bin`);
  }
  candidates.push("/opt/homebrew/opt/postgresql/bin", "/usr/local/opt/postgresql/bin");
  try {
    const app = "/Applications/Postgres.app/Contents/Versions";
    for (const version of readdirSync(app).sort().reverse()) {
      candidates.push(join(app, version, "bin"));
    }
  } catch {
    // Postgres.app not installed; the remaining candidates or PATH may match.
  }
  const pathDirs = (process.env.PATH ?? "").split(":").filter(Boolean);
  candidates.push(...pathDirs);
  for (const dir of candidates) {
    if (dir && existsSync(join(dir, "initdb")) && existsSync(join(dir, "pg_ctl"))) return dir;
  }
  throw new Error(
    "PostgreSQL server binaries (initdb, pg_ctl) not found. Install PostgreSQL 17 " +
      "(e.g. `brew install postgresql@17`) or set PANAM_VERIFY_PG_BIN to its bin directory.",
  );
}

function freeLoopbackPort() {
  return new Promise((resolvePort, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolvePort(port));
    });
  });
}

async function createDatabase(connectionString, name) {
  const { default: pg } = await import("pg");
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    await client.query(`CREATE DATABASE ${name}`);
  } finally {
    await client.end();
  }
}

async function createRuntimeRoles(connectionString) {
  const { default: pg } = await import("pg");
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    // The migrations create the panam_app / panam_auth / panam_vault group roles.
    // panam_b1_test_writer is the independent-writer stand-in required by the
    // `backend/b1.test.ts` environment; it carries the same app-scope privileges.
    await client.query(`
      CREATE ROLE panam_b1_app LOGIN IN ROLE panam_app;
      CREATE ROLE panam_b1_auth LOGIN IN ROLE panam_auth;
      CREATE ROLE panam_b1_vault LOGIN IN ROLE panam_vault;
      CREATE ROLE panam_b1_test_writer LOGIN IN ROLE panam_app;
    `);
  } finally {
    await client.end();
  }
}

function summarize(reportPath) {
  return readFile(reportPath, "utf8")
    .then((raw) => JSON.parse(raw))
    .then((report) => {
      let passed = 0;
      let failed = 0;
      let skipped = 0;
      const skippedFiles = new Set();
      for (const result of report.testResults ?? []) {
        const file = result.name ? `backend/${basename(result.name)}` : "unknown file";
        let assertions = 0;
        for (const assertion of result.assertionResults ?? []) {
          assertions += 1;
          if (assertion.status === "passed") passed += 1;
          else if (assertion.status === "failed") failed += 1;
          else {
            skipped += 1;
            skippedFiles.add(file);
          }
        }
        if (assertions === 0 && ["skipped", "pending"].includes(result.status)) {
          skipped += 1;
          skippedFiles.add(file);
        }
      }
      return { passed, failed, skipped, skippedFiles: [...skippedFiles].sort() };
    })
    .catch(() => undefined);
}

async function main() {
  if (process.version !== "v24.15.0") {
    log(`warning: pinned runtime is Node 24.15.0; running on ${process.version}`);
  }
  const binDir = pgBinDir();
  log(`PostgreSQL binaries: ${binDir}`);
  const workDir = await mkdtemp(join(os.tmpdir(), "panam-verify-backend-"));
  const cluster = join(workDir, "cluster");
  const port = await freeLoopbackPort();
  const operatorUrl = `postgresql://${operatorRole}@127.0.0.1:${port}/${databaseName}`;

  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    try {
      await exec(join(binDir, "pg_ctl"), ["-D", cluster, "-m", "fast", "-w", "stop"]);
    } catch {
      // The cluster may not have started; the temporary directory is removed regardless.
    }
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  };
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => {
      void stop().finally(() => process.exit(130));
    });
  }

  let exitCode = 1;
  try {
    log(`initdb cluster in ${workDir} (deleted afterwards)`);
    await exec(join(binDir, "initdb"), [
      "-D",
      cluster,
      "--auth=trust",
      `--username=${operatorRole}`,
      "--locale=C",
      "--encoding=UTF8",
    ]);
    log(`starting PostgreSQL on 127.0.0.1:${port}`);
    await exec(join(binDir, "pg_ctl"), [
      "-D",
      cluster,
      "-l",
      join(workDir, "postgres.log"),
      "-o",
      `-h 127.0.0.1 -p ${port} -c unix_socket_directories=`,
      "-w",
      "start",
    ]);

    await createDatabase(`postgresql://${operatorRole}@127.0.0.1:${port}/postgres`, databaseName);
    log(`applying backend migrations to ${databaseName}`);
    await exec(process.execPath, ["backend/migrate.mjs"], {
      cwd: repoRoot,
      env: { ...process.env, PANAM_B1_DATABASE: databaseName, DATABASE_URL_UNPOOLED: operatorUrl },
    });
    await createRuntimeRoles(operatorUrl);
    log(
      "runtime roles panam_b1_app / panam_b1_auth / panam_b1_vault / panam_b1_test_writer created",
    );

    const removed = hostedGates.filter((name) => process.env[name] !== undefined);
    const testEnv = { ...process.env };
    for (const name of [...hostedGates, ...localGates]) delete testEnv[name];
    for (const name of localGates) testEnv[name] = operatorUrl;
    testEnv.PANAM_BACKEND_CONTAINMENT = "true";
    if (removed.length > 0) log(`removed hosted gates from environment: ${removed.join(", ")}`);

    const reportPath = join(workDir, "backend-report.json");
    log("running backend suite serially (vitest, no file parallelism)");
    const child = spawn(
      process.execPath,
      [
        join(repoRoot, "node_modules", "vitest", "vitest.mjs"),
        "run",
        "--config",
        "backend/vitest.config.ts",
        "--no-file-parallelism",
        "--reporter=default",
        "--reporter=json",
        `--outputFile.json=${reportPath}`,
      ],
      { cwd: repoRoot, env: testEnv, stdio: "inherit" },
    );
    exitCode = await new Promise((resolveCode, reject) => {
      child.once("error", reject);
      child.once("exit", resolveCode);
    });

    const summary = await summarize(reportPath);
    console.log("");
    console.log("============================================================");
    if (summary) {
      log(
        `backend suite: ${summary.passed} passed, ${summary.failed} failed, ${summary.skipped} skipped`,
      );
      if (summary.skippedFiles.length > 0) {
        log("environment-gated (skipped) suites:");
        for (const file of summary.skippedFiles) log(`  - ${file}`);
      }
    } else {
      log("backend suite finished; see vitest output above for the pass/skip counts");
    }
    log(
      "local gates set: " + localGates.join(", ") + " (disposable loopback " + databaseName + ")",
    );
    console.log("------------------------------------------------------------");
    console.log(
      `${label} NOTE: skipped suites are environment-gated (isolated Neon / object storage / Gmail ` +
        `liveness). This disposable local-PostgreSQL run verifies local backend logic only and is ` +
        `NOT full backend acceptance; hosted verification stays blocked per ` +
        `docs/14-known-issues.md §S1.2 / §CR6 until separately authorized.`,
    );
    console.log("============================================================");
  } catch (error) {
    console.error(label, "failed:", error instanceof Error ? error.message : error);
    exitCode = 1;
  } finally {
    await stop();
  }
  process.exit(exitCode);
}

await main();
