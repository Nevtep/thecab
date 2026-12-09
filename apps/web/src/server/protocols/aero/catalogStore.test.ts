/** The statements of the persisted catalog, against a recording database: no connection. */
import assert from "node:assert/strict";
import test, { mock } from "node:test";

import { getTableName, type SQL, type Table } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";

type Row = Record<string, unknown>;
type Insert = { table: string; rows: Row[]; conflict: "nothing" | "update"; set?: Row; setWhere?: string; params?: unknown[] };

const inserts: Insert[] = [];
let failOnInsert = 0;
let stored: Row[] = [];
const updates: Array<{ set: string; params: unknown[] }> = [];
/** Whether the other process holds the advisory lock, and what the transaction did. */
let lockHeld = false;
const transactionLog: string[] = [];
const fakeDb = (name: "db" | "tx") => ({
  select: () => ({ from: () => ({ where: async () => stored }) }),
  update: () => ({
    set: (value: { metadataJson: SQL }) => ({
      where: async () => {
        const { sql, params } = new PgDialect().sqlToQuery(value.metadataJson);
        updates.push({ set: sql, params });
      },
    }),
  }),
  insert: (table: Table) => ({
    values: (value: Row | Row[]) => {
      const record = (extra: Partial<Insert>) => {
        if (failOnInsert === inserts.length + 1) throw new Error("DB_DOWN");
        transactionLog.push(`${name}:insert`);
        inserts.push({ table: getTableName(table), rows: [value].flat(), conflict: "nothing", ...extra });
      };
      return {
        onConflictDoNothing: async () => record({}),
        onConflictDoUpdate: async (config: { set: Row; setWhere?: SQL }) => {
          const where = config.setWhere ? new PgDialect().sqlToQuery(config.setWhere) : null;
          record({ conflict: "update", set: config.set, setWhere: where?.sql, params: where?.params });
        },
      };
    },
  }),
});
mock.module("@/server/db/client", {
  namedExports: {
    getDb: () => ({
      ...fakeDb("db"),
      transaction: async (work: (tx: unknown) => Promise<unknown>) => {
        transactionLog.push("begin");
        try {
          const result = await work({
            ...fakeDb("tx"),
            execute: async (query: SQL) => {
              const { sql, params } = new PgDialect().sqlToQuery(query);
              transactionLog.push(`${sql} ${JSON.stringify(params)}`);
              return { rows: [{ locked: !lockHeld }] };
            },
          });
          transactionLog.push("commit");
          return result;
        } catch (error) {
          transactionLog.push("rollback");
          throw error;
        }
      },
    }),
  },
});

const POOL = "0x00000000000000000000000000000000000000a1";
const GAUGE = "0x00000000000000000000000000000000000000b2";
const records = {
  pools: [{ pool: POOL, targetFactory: GAUGE, blockNumber: 5n }],
  gauges: [{ gauge: GAUGE, pool: POOL, gaugeFactory: POOL, blockNumber: 6n }],
};
const sync = { lastSyncedBlock: 900n, syncedAt: new Date("2026-12-07T00:00:00.000Z") };

async function store() {
  inserts.length = 0;
  return (await import("./catalogStore")).aeroCatalogDbStore;
}

test("records are appended idempotently and the cursor is written last, only forwards", async () => {
  failOnInsert = 0;
  await (await store()).save(8453, records, sync);

  assert.deepEqual(inserts.map((item) => [item.table, item.conflict, item.rows.map((row) => [row.addressKind, row.address])]), [
    ["engine_v2_protocol_known_addresses", "nothing", [["aero_registry_pool", POOL], ["aero_registry_gauge", GAUGE]]],
    ["engine_v2_protocol_known_addresses", "update", [["aero_registry_sync", "0x7b2a2c12dc5ea2a31455952a05031c3e4bb28f3e"]]],
  ]);
  assert.deepEqual(inserts[1]!.rows[0]!.metadataJson, { lastSyncedBlock: "900", syncedAt: "2026-12-07T00:00:00.000Z" });
  assert.match(inserts[1]!.setWhere!, /lastSyncedBlock.*::bigint <= /s);
  assert.deepEqual(inserts[1]!.params, ["900"]);
});

test("a write that fails leaves the cursor where it was", async () => {
  failOnInsert = 1;
  await assert.rejects((await store()).save(8453, records, sync), /DB_DOWN/);
  assert.deepEqual(inserts, []);
});

test("the stored rows are read back as the catalog and its sync state", async () => {
  stored = [
    { addressKind: "aero_registry_pool", address: POOL, metadataJson: { poolType: "stable" } },
    { addressKind: "aero_registry_gauge", address: GAUGE, metadataJson: { pool: POOL } },
  ];
  assert.deepEqual(await (await store()).readCatalog(8453), { pools: new Map([[POOL, "stable"]]), gauges: new Map([[GAUGE, POOL]]) });

  stored = [{ addressKind: "aero_registry_sync", address: POOL, metadataJson: { lastSyncedBlock: "900", syncedAt: "2026-12-07T00:00:00.000Z" } }];
  assert.deepEqual(await (await store()).readSync(8453), sync);

  stored = [];
  assert.equal(await (await store()).readSync(8453), null);
});

test("a pool type is added to the stored metadata of its pool, keeping the rest", async () => {
  await (await store()).savePoolType(8453, POOL, "stable");

  assert.match(updates[0]!.set, /"metadata_json" \|\| \$1::jsonb/);
  assert.deepEqual(updates[0]!.params, ['{"poolType":"stable"}']);
});

const LOCK = "select pg_try_advisory_xact_lock($1, $2) as locked [1097167471,8453]";

test("a sync takes a transaction-scoped advisory lock of the chain and writes inside that transaction", async () => {
  failOnInsert = 0;
  lockHeld = false;
  transactionLog.length = 0;
  const catalog = await store();

  const done = await catalog.trySync(8453, async (locked) => {
    await locked.save(8453, records, sync);
    return "synced";
  });

  assert.deepEqual(done, { value: "synced" });
  assert.deepEqual(transactionLog, ["begin", LOCK, "tx:insert", "tx:insert", "commit"]);
});

test("a held lock runs nothing, and a failed sync rolls its transaction back", async () => {
  const catalog = await store();
  lockHeld = true;
  transactionLog.length = 0;
  assert.equal(await catalog.trySync(8453, async () => assert.fail("must not run")), null);
  assert.deepEqual(transactionLog, ["begin", LOCK, "commit"]);

  lockHeld = false;
  transactionLog.length = 0;
  await assert.rejects(catalog.trySync(8453, async () => { throw new Error("HYPERSYNC_UNAVAILABLE"); }), /HYPERSYNC_UNAVAILABLE/);
  assert.deepEqual(transactionLog, ["begin", LOCK, "rollback"]);
});
