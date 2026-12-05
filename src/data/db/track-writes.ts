import { Dexie, type DBCoreTransaction } from "dexie";

type Row = Record<string, unknown>;
type Changes = Map<string, Row | undefined>;
export type TrackedWrites = Map<string, Changes>;
export const trackedWrites = new WeakMap<DBCoreTransaction, TrackedWrites>();

export function cloudDatabaseName(ownerId: string) {
  return `panam-cloud-${ownerId}`;
}

export function isCloudDatabase(db: Dexie) {
  return db.name.startsWith("panam-cloud-");
}

/** Observe the first preimage of each key inside the native IndexedDB transaction. */
export function trackWrites(db: Dexie) {
  db.use({
    stack: "dbcore",
    name: "Panam sync outbox",
    level: 3,
    create(core) {
      return {
        ...core,
        table(name) {
          const table = core.table(name);
          return {
            ...table,
            mutate(request) {
              const changes = trackedWrites.get(request.trans)?.get(name);
              if (!changes) return table.mutate(request);
              const index = table.schema.primaryKey;
              // Preserve Dexie's transaction-aware promise chain for direct callers.
              const keys =
                request.type === "deleteRange"
                  ? table
                      .query({
                        trans: request.trans,
                        values: false,
                        query: { index, range: request.range },
                      })
                      .then(({ result }) => result)
                  : Dexie.Promise.resolve(
                      request.keys ??
                        (request.type === "delete" ? [] : request.values.map((row: Row) => row.id)),
                    );
              return keys.then((found) => {
                const untouched = found.filter(
                  (key): key is string => typeof key === "string" && !changes.has(key),
                );
                if (!untouched.length) return table.mutate(request);
                return table.getMany({ trans: request.trans, keys: untouched }).then((rows) => {
                  for (const [i, key] of untouched.entries()) {
                    if (!changes.has(key)) changes.set(key, rows[i] as Row | undefined);
                  }
                  return table.mutate(request);
                });
              });
            },
          };
        },
      };
    },
  });
}
