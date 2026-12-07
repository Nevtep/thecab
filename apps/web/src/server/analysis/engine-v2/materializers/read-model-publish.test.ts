import assert from "node:assert/strict";
import test from "node:test";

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
