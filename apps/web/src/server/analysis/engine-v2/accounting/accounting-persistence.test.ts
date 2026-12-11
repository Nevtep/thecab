import assert from "node:assert/strict";
import test from "node:test";
import { getTableName, type Table } from "drizzle-orm";

import { persistAccountingOutputs, toCashFlowValues } from "./index";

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

test("several open entries of one token are stored as one inventory row with their total, never dropped", async () => {
  const stored: Array<Record<string, unknown>> = [];
  const db = {
    delete: () => ({ where: async () => {} }),
    insert: () => ({
      values: (rows: Array<Record<string, unknown>>) => ({
        onConflictDoNothing: async () => {
          for (const row of rows) if (!stored.some((item) => item.tokenAddress === row.tokenAddress)) stored.push(row);
        },
      }),
    }),
  };
  const usdc = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
  const base = { chainId: 8453, walletAddress: "0x00000000000000000000000000000000000000aa", valueUsd: null, valuationStatus: "unknown" };

  await persistAccountingOutputs({
    db: db as never,
    chainId: 8453,
    walletAddress: base.walletAddress,
    residualInventory: [
      // An open withdrawal lot and a receipt that belongs to no pool.
      { ...base, tokenAddress: usdc, amountRaw: "100", coverageStatus: "full", reasonCodes: [] },
      { ...base, tokenAddress: usdc, amountRaw: "25", coverageStatus: "partial", reasonCodes: ["unclassified_movement"] },
    ],
  });

  assert.deepEqual(stored.map((row) => [row.tokenAddress, row.amountRaw, row.coverageStatus, row.reasonCodes]), [
    [usdc, "125", "partial", ["unclassified_movement"]],
  ]);
});

test("a cash flow with no domain event, like a gas fee, is stored without a source event id", () => {
  const values = toCashFlowValues({
    event: {
      id: "0xabc", chainId: 8453, walletAddress: "0x00000000000000000000000000000000000000AA", eventType: "gas_fee", eventFamily: "cashflow",
      occurredAt: new Date(0), txHash: "0xabc", sequenceIndex: 0, coverageStatus: "full", confidence: "high", reasonCodes: [],
    },
    flowKind: "gas_fee",
    tokenAddress: "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
    amountRaw: "21000",
  });

  assert.equal(values.sourceDomainEventId, null);
  assert.equal(values.txHash, "0xabc");
});
