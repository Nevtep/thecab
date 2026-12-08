import assert from "node:assert/strict";
import test from "node:test";
import { getTableName, type Table } from "drizzle-orm";

import { persistAccountingOutputs } from "./index";

test("a new run replaces the wallet's derived accounting rows instead of copying them", async () => {
  const operations: string[] = [];
  const db = {
    delete: (table: Table) => ({ where: async () => { operations.push(`delete ${getTableName(table)}`); } }),
    insert: (table: Table) => ({
      values: () => ({ onConflictDoNothing: async () => { operations.push(`insert ${getTableName(table)}`); } }),
    }),
  };

  await persistAccountingOutputs({
    db: db as never,
    chainId: 8453,
    walletAddress: "0x00000000000000000000000000000000000000AA",
    lots: [{} as never],
    cashFlows: [{} as never],
    residualInventory: [],
  });

  assert.deepEqual(operations, [
    "delete engine_v2_accounting_lots", "insert engine_v2_accounting_lots",
    "delete engine_v2_cash_flows", "insert engine_v2_cash_flows",
    "delete engine_v2_residual_inventory",
  ]);
});

test("the replacement runs in one transaction, so a failed insert cannot leave the rows deleted", async () => {
  const outside: string[] = [];
  const inside: string[] = [];
  const handle = (operations: string[]) => ({
    delete: (table: Table) => ({ where: async () => { operations.push(`delete ${getTableName(table)}`); } }),
    insert: (table: Table) => ({
      values: () => ({ onConflictDoNothing: async () => { operations.push(`insert ${getTableName(table)}`); } }),
    }),
  });
  const db = { ...handle(outside), transaction: async (run: (tx: unknown) => Promise<unknown>) => run(handle(inside)) };

  await persistAccountingOutputs({
    db: db as never,
    chainId: 8453,
    walletAddress: "0x00000000000000000000000000000000000000AA",
    lots: [{} as never],
  });

  assert.deepEqual(outside, []);
  assert.deepEqual(inside, ["delete engine_v2_accounting_lots", "insert engine_v2_accounting_lots"]);
});
