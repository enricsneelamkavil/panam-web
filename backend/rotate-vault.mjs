import { parseArgs } from "node:util";
import pg from "pg";
import { z } from "zod";
import { rotateVaultBatch } from "./vault-credentials.ts";

async function run() {
  const { values } = parseArgs({
    options: {
      apply: { type: "boolean" },
      limit: { type: "string", default: "25" },
      cursor: { type: "string" },
    },
  });
  let url;
  try {
    url = new URL(process.env.PANAM_VAULT_ROTATION_DATABASE_URL ?? "");
    if (
      url.protocol !== "postgresql:" ||
      url.hostname !== "127.0.0.1" ||
      !url.port ||
      !/^\/panam_b1_[a-z0-9_]+$/.test(url.pathname) ||
      url.search ||
      url.hash
    )
      throw new Error();
  } catch {
    throw new Error("S3 uses a direct loopback URL for a disposable panam_b1_* database.");
  }
  const keys = z
    .record(z.string().min(1), z.string().regex(/^[A-Za-z0-9_-]{43}$/))
    .parse(JSON.parse(process.env.VAULT_KEYS_JSON ?? ""));
  const activeKeyId = z.string().min(1).parse(process.env.VAULT_ACTIVE_KEY_ID);
  const client = new pg.Client({ connectionString: url.toString(), connectionTimeoutMillis: 5000 });
  try {
    await client.connect();
    const result = await rotateVaultBatch(client, {
      keys,
      activeKeyId,
      mode: values.apply ? "apply" : "inventory",
      limit: Number(values.limit),
      ...(values.cursor !== undefined && { cursor: values.cursor }),
    });
    console.log(JSON.stringify(result, null, 2));
    if (result.retirementBlockers) process.exitCode = 2;
  } finally {
    await client.end();
  }
}

try {
  await run();
} catch {
  // Driver and argument errors may embed connection details or supplied values.
  console.error(
    "Vault batch failed. Check the local connection, operator role, keyring and batch arguments. Resume from the last committed cursor.",
  );
  process.exitCode = 1;
}
