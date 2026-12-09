/** Persisted `migrated_from` links (S5), from the real migration fixtures. */
import assert from "node:assert/strict";
import test, { mock } from "node:test";

import { getTableName, type Table } from "drizzle-orm";

import { MIGRATION_WALLET, migrationRegistry, migrationTx } from "@/server/protocols/aero/migrationFixtureTx";

type Row = Record<string, unknown>;

const written = new Map<string, Row[]>();
let txHash = "";
mock.module("@/server/db/client", {
  namedExports: {
    getDb: () => {
      const db: Record<string, unknown> = {
        select: () => ({ from: () => ({ where: async () => [{ id: "canonical-1", txHash }] }) }),
        delete: () => ({ where: async () => undefined }),
        insert: (table: Table) => ({
          values: (value: Row | Row[]) => {
            const name = getTableName(table);
            const rows = Array.isArray(value) ? value : [value];
            written.set(name, [...(written.get(name) ?? []), ...rows]);
            return {
              onConflictDoNothing: async () => undefined,
              onConflictDoUpdate: () => Object.assign(Promise.resolve(), {
                returning: async () => rows.map((row) => ({ id: `event-${row.txEventIndex}` })),
              }),
            };
          },
        }),
      };
      db.transaction = async (run: (trx: unknown) => Promise<unknown>) => run(db);
      return db;
    },
  },
});

async function persistedLinks(name: "migration-slipstream-lp" | "migration-deposit-venft") {
  const { runEngineV2ClassifyChronological } = await import("./engine-v2-classification.task");
  const tx = migrationTx(name);
  txHash = tx.hash.toLowerCase();
  written.clear();
  const spies = (["info", "log"] as const).map((method) => mock.method(console, method, () => undefined));
  try {
    await runEngineV2ClassifyChronological({
      chainId: 8453,
      walletAddress: MIGRATION_WALLET,
      collectionRunId: "00000000-0000-4000-8000-000000000000",
    }, {
      loadTransactions: async () => [tx],
      loadRegistry: async () => migrationRegistry(),
      trigger: async () => undefined,
    });
  } finally {
    spies.forEach((spy) => spy.mock.restore());
  }
  return (written.get("engine_v2_domain_event_links") ?? [])
    .filter((link) => link.linkKind === "migrated_from")
    .map((link) => [link.entityType, link.entityId, (link.evidenceJson as Row).migratedToEntityId]);
}

test("an LP migration persists a migrated_from link from the new to the old position", async () => {
  assert.deepEqual(await persistedLinks("migration-slipstream-lp"), [[
    "deposit",
    "8453:0x827922686190790b37229fd06084350e74485b72:78321973",
    "8453:0x4857db576ee0e45f10525ec59527bfd10beec60b:62671",
  ]]);
});

test("a lock migration persists a migrated_from link between the two escrows", async () => {
  assert.deepEqual(await persistedLinks("migration-deposit-venft"), [[
    "governance_lock",
    "8453:0xebf418fe2512e7e6bd9b87a8f0f294acdc67e6b4:110971",
    "8453:0xbf7977e1521e9a3032bf7243ee4712f311f13915:10137",
  ]]);
});
