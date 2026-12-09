import assert from "node:assert/strict";
import test from "node:test";

import { PgDialect } from "drizzle-orm/pg-core";

import { persistReadModelRows } from "./read-model-adapters";

const row = { chainId: 8453, walletAddress: "0xaa", surface: "deposits", rowKey: "1", coverageStatus: "full", confidence: "high", rowJson: {}, evidenceJson: {} } as never;

test("stale rows are removed and new ones written inside one transaction", async () => {
  const log: string[] = [];
  const tx = {
    delete: () => ({ where: async () => { log.push("delete"); } }),
    insert: () => ({ values: () => ({ onConflictDoUpdate: async () => { log.push("upsert"); } }) }),
  };
  const db = {
    ...tx,
    delete: () => { throw new Error("outside the transaction"); },
    transaction: async (run: (inner: typeof tx) => Promise<void>) => { log.push("begin"); await run(tx); log.push("commit"); },
  };
  await persistReadModelRows({ db: db as never, rows: [row] });
  assert.deepEqual(log, ["begin", "delete", "upsert", "commit"]);
});

function recorder() {
  const deletes: unknown[][] = [];
  const upserts: unknown[][] = [];
  const db = {
    delete: () => ({ where: async (condition: never) => { deletes.push(new PgDialect().sqlToQuery(condition).params); } }),
    insert: () => ({ values: (values: unknown[]) => ({ onConflictDoUpdate: async () => { upserts.push(values); } }) }),
  };
  return { db: db as never, deletes, upserts };
}

test("a recomputed surface without rows is cleared for that chain and wallet only", async () => {
  const { db, deletes } = recorder();
  await persistReadModelRows({ db, rows: [row], recomputed: { chainId: 8453, walletAddress: "0xAA", surfaces: ["deposits", "rewards"] } });
  assert.deepEqual(deletes, [[8453, "0xaa", "deposits", "1"], [8453, "0xaa", "rewards"]]);
});

test("a recomputation without any row clears its surfaces and writes nothing", async () => {
  const { db, deletes, upserts } = recorder();
  await persistReadModelRows({ db, rows: [], recomputed: { chainId: 8453, walletAddress: "0xaa", surfaces: ["rewards"] } });
  assert.deepEqual(deletes, [[8453, "0xaa", "rewards"]]);
  assert.deepEqual(upserts, []);
});

test("without a recomputation scope, surfaces absent from the rows are kept", async () => {
  const { db, deletes } = recorder();
  await persistReadModelRows({ db, rows: [row] });
  await persistReadModelRows({ db, rows: [] });
  assert.deepEqual(deletes, [[8453, "0xaa", "deposits", "1"]]);
});
