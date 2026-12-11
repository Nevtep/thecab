import assert from "node:assert/strict";
import test from "node:test";

import { PgDialect } from "drizzle-orm/pg-core";

import { persistEnrichmentNeeds, type EngineV2EnrichmentNeedInput } from "./enrichment.repository";

type Insert = { values: Array<Record<string, unknown>>; conflict: "nothing" | { set: Record<string, unknown>; target: unknown; setWhere: unknown } };

function recordingDb() {
  const inserts: Insert[] = [];
  const db = {
    insert: () => ({
      values: (values: Array<Record<string, unknown>>) => ({
        onConflictDoNothing: async () => { inserts.push({ values, conflict: "nothing" }); },
        onConflictDoUpdate: async (config: { set: Record<string, unknown>; target: unknown; setWhere: unknown }) => {
          inserts.push({ values, conflict: config });
        },
      }),
    }),
  };
  return { db, inserts };
}

const need = (needType: string, targetId: string): EngineV2EnrichmentNeedInput => ({
  chainId: 8453,
  walletAddress: "0x0000000000000000000000000000000000000001",
  needType,
  targetType: needType === "pool_definition" ? "pool" : "token",
  targetId,
});

test("a pool definition raised again requeues a need that failed or stayed unresolved", async () => {
  const { db, inserts } = recordingDb();
  await persistEnrichmentNeeds({ db: db as never, needs: [need("pool_definition", "0xpool"), need("token_metadata", "0xtoken")] });

  const pools = inserts.find((insert) => insert.values.some((row) => row.needType === "pool_definition"))!;
  assert.deepEqual(pools.values.map((row) => row.needType), ["pool_definition"]);
  assert.notEqual(pools.conflict, "nothing");
  const conflict = pools.conflict as Exclude<Insert["conflict"], "nothing">;
  assert.equal(conflict.set.status, "queued");
  const where = new PgDialect().sqlToQuery(conflict.setWhere as never);
  assert.match(where.sql, /"status" in \(\$1, \$2\)/);
  assert.deepEqual(where.params, ["failed", "unresolved"]);
});

test("other needs keep the first row: a resolved, failed or unresolved one is not queued again", async () => {
  const { db, inserts } = recordingDb();
  await persistEnrichmentNeeds({ db: db as never, needs: [need("token_metadata", "0xtoken"), need("historical_price", "0xtoken")] });
  assert.deepEqual(inserts.map((insert) => insert.conflict), ["nothing"]);
  assert.deepEqual(inserts[0]!.values.map((row) => row.needType), ["token_metadata", "historical_price"]);
});

test("no needs, no insert", async () => {
  const { db, inserts } = recordingDb();
  assert.deepEqual(await persistEnrichmentNeeds({ db: db as never, needs: [] }), { queuedCount: 0 });
  assert.equal(inserts.length, 0);
});
