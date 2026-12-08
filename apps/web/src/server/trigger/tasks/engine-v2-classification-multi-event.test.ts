/** Several domain events per transaction (S3). Metarouter input is SYNTHETIC. */
import assert from "node:assert/strict";
import test, { mock } from "node:test";

import { getTableName, type SQL, type Table } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";

import {
  NPM, POOL, ROUTER, SWAP_POOL, TOKEN_A, TOKEN_B, WALLET,
  buildTx, commandInput, erc20, executeData, nftMint, npmEvent, registry,
} from "@/server/protocols/aero/syntheticMetarouterTx";

type Row = Record<string, unknown>;

const written = new Map<string, Row[]>();
const deleted: Array<{ table: string; sql: string; params: unknown[] }> = [];
mock.module("@/server/db/client", {
  namedExports: {
    getDb: () => {
      const db: Record<string, unknown> = {
        select: () => ({ from: () => ({ where: async () => [{ id: "canonical-1", txHash: "0xfeed" }] }) }),
        delete: (table: Table) => ({
          where: async (condition: SQL) => {
            deleted.push({ table: getTableName(table), ...new PgDialect().sqlToQuery(condition) });
          },
        }),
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

test("each operation is persisted as its own event and stale event positions are removed", async () => {
  const { runEngineV2ClassifyChronological } = await import("./engine-v2-classification.task");
  const spies = (["info", "log"] as const).map((name) => mock.method(console, name, () => undefined));
  try {
    await runEngineV2ClassifyChronological({
      chainId: 8453,
      walletAddress: WALLET,
      collectionRunId: "00000000-0000-4000-8000-000000000000",
    }, {
      loadTransactions: async () => [buildTx({
        data: executeData([
          { byte: 0x00 },
          { byte: 0x24, input: commandInput(0x24, { token0: TOKEN_A, token1: TOKEN_B, recipient: WALLET }) },
        ]),
        logs: [
          erc20(TOKEN_A, WALLET, SWAP_POOL, 40n), erc20(TOKEN_B, SWAP_POOL, ROUTER, 50n),
          erc20(TOKEN_A, WALLET, POOL, 90n), erc20(TOKEN_B, ROUTER, POOL, 50n),
          nftMint(WALLET, 7n), npmEvent("IncreaseLiquidity", 7n, 90n, 50n),
        ],
      })],
      loadRegistry: async () => registry(),
      trigger: async () => undefined,
    });
  } finally {
    spies.forEach((spy) => spy.mock.restore());
  }

  const events = written.get("engine_v2_domain_events")!;
  assert.deepEqual(events.map((event) => [event.txEventIndex, event.eventType]), [[0, "swap"], [1, "manual_position_created"]]);
  const metadata = events[1]!.metadataJson as Row;
  assert.equal(metadata.depositId, `8453:${NPM}:7`);
  assert.equal(metadata.protocolVersion, "aero");
  // The swap carries only its own quantities and no deposit identity from the router.
  assert.equal((events[0]!.metadataJson as Row).depositId, undefined);
  assert.equal(((events[0]!.evidenceJson as Row).movements as unknown[]).length, 2);
  const links = written.get("engine_v2_domain_event_links")!;
  assert.deepEqual(links.map((link) => [link.domainEventId, link.entityType]), [["event-1", "deposit"], ["event-1", "pool"]]);
  assert.equal(written.get("engine_v2_classified_transactions")!.length, 1);
  assert.equal(written.get("engine_v2_classification_traces")!.length, 2);

  const cleanup = deleted.filter((entry) => entry.table === "engine_v2_domain_events");
  assert.equal(cleanup.length, 1);
  assert.match(cleanup[0]!.sql, /"tx_event_index" >= \$4/);
  assert.deepEqual(cleanup[0]!.params, [8453, WALLET, "0xfeed", 2]);
});
