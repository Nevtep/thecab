/** Pool-definition enrichment of Aero basic pools (S13). Registry logs and RPC answers are SYNTHETIC. */
import assert from "node:assert/strict";
import test, { mock } from "node:test";

import { encodeFunctionResult, parseAbi, decodeFunctionData, toFunctionSelector, type Hex } from "viem";

import { AERO_USDC_POOL, CL_POOLS, STABLE_FACTORY, basicPoolChain, type ChainPool } from "@/server/protocols/aero/basicPoolChain";

type Row = Record<string, unknown>;

const inserted: Row[] = [];
let ethCall: (chainId: number, to: string, data: Hex) => Promise<Hex>;
/** The deployment whose registry logs and persisted catalog the worker sees. */
let deployment = basicPoolChain();
/** Stored transaction of the need, if any. */
let needBlock: string | null = null;
mock.module("@/server/history-source", {
  namedExports: { getHistorySource: () => ({ findContractLogs: deployment.findLogs }) },
});
mock.module("@/server/protocols/aero/catalogStore", {
  namedExports: {
    aeroCatalogDbStore: Object.fromEntries(["readSync", "readCatalog", "save", "savePoolType", "trySync"].map((name) => [
      name, (...args: unknown[]) => (deployment.catalog.store as unknown as Record<string, (...input: unknown[]) => unknown>)[name]!(...args),
    ])),
  },
});
mock.module("@/server/db/client", {
  namedExports: {
    getDb: () => ({
      select: () => ({ from: () => ({ where: () => ({
        orderBy: () => ({ limit: async () => [] }),
        limit: async () => (needBlock ? [{ blockNumber: needBlock }] : []),
      }) }) }),
      insert: () => ({ values: (rows: Row[]) => ({ onConflictDoNothing: async () => { inserted.push(...rows); } }) }),
      update: () => ({ set: () => ({ where: async () => undefined }) }),
    }),
  },
});
mock.module("@/server/providers/alchemy", {
  namedExports: {
    getHistoricalTokenPricesByAddress: async () => ({ data: [] }),
    alchemyRpc: async (_method: string, params: [{ to: string; data: Hex }], options: { chainId: number }) =>
      ethCall(options.chainId, params[0].to, params[0].data),
  },
});

async function resolve(poolAddress: string) {
  const { resolveEnrichmentNeed } = await import("./engine-v2-enrichment.task");
  inserted.length = 0;
  const spies = (["info", "log", "warn", "error"] as const).map((method) => mock.method(console, method, () => undefined));
  try {
    return await resolveEnrichmentNeed({
      id: "need", chainId: 8453, walletAddress: "0x0000000000000000000000000000000000000001",
      needType: "pool_definition", targetType: "pool", targetId: poolAddress, requestJson: { poolAddress, txHash: "0xabc" },
    });
  } finally {
    spies.forEach((spy) => spy.mock.restore());
  }
}

for (const [type, poolType] of [["V2_VOLATILE", "volatile"], ["V2_STABLE", "stable"]] as const) {
  test(`a ${poolType} Aero basic pool without stable() or tickSpacing() resolves its tokens and type`, async () => {
    const pool = type === "V2_VOLATILE" ? AERO_USDC_POOL : {
      ...AERO_USDC_POOL,
      address: "0x5a5a000000000000000000000000000000000001",
      factory: STABLE_FACTORY,
      type,
    };
    deployment = basicPoolChain({ pools: [pool] });
    ethCall = deployment.ethCall;

    assert.equal(await resolve(pool.address), "resolved");
    assert.deepEqual(inserted.map((row) => row.stateJson), [{
      ...(inserted[0]!.stateJson as Row), token0: pool.token0, token1: pool.token1, tickSpacing: null, poolType,
    }]);
  });
}

test("a pool the registry never recorded stays unresolved", async () => {
  // The pool answers its own reads, but the registry logs name another one.
  deployment = basicPoolChain({ pools: [CL_POOLS[0]!] });
  ethCall = basicPoolChain().ethCall;

  assert.equal(await resolve(AERO_USDC_POOL.address), "unresolved");
  assert.deepEqual(inserted, []);
});

test("a pool whose type cannot be read fails the need instead of resolving it", async () => {
  deployment = basicPoolChain();
  ethCall = async (chainId, to, data) => {
    if (data.startsWith(toFunctionSelector("function POOL_TYPE()"))) throw new Error("RPC_UNAVAILABLE");
    return deployment.ethCall(chainId, to, data);
  };

  assert.equal(await resolve(AERO_USDC_POOL.address), "failed");
  assert.deepEqual(inserted, []);
});

test("a pool that answers tickSpacing() is resolved as before, without Aero reads", async () => {
  const abi = parseAbi(["function tickSpacing() view returns (int24)"]);
  const chain = basicPoolChain();
  deployment = chain;
  ethCall = async (chainId, to, data) => {
    try {
      decodeFunctionData({ abi, data });
      return encodeFunctionResult({ abi, functionName: "tickSpacing", result: 100 });
    } catch {
      return chain.ethCall(chainId, to, data);
    }
  };

  assert.equal(await resolve(AERO_USDC_POOL.address), "resolved");
  assert.equal((inserted[0]!.stateJson as Row).tickSpacing, 100);
  assert.ok(chain.reads.every((read) => /:token[01]$/.test(read)));
  assert.deepEqual(chain.scans, []);
});

test("a pool newer than the catalog refreshes it an hour after the last sync, as classification does", async () => {
  const pools: ChainPool[] = [CL_POOLS[0]!];
  deployment = basicPoolChain({ pools, tip: 70_000_000n });
  ethCall = basicPoolChain().ethCall;
  needBlock = "70000010";
  const synced = (age: number) => { deployment.memory.state.sync = { ...deployment.memory.state.sync!, syncedAt: new Date(Date.now() - age) }; };

  assert.equal(await resolve(AERO_USDC_POOL.address), "unresolved");
  pools.push({ ...AERO_USDC_POOL, block: 70_000_005n });
  assert.equal(await resolve(AERO_USDC_POOL.address), "unresolved");
  assert.equal(deployment.scans.length, 1);

  synced(60 * 60 * 1000);
  needBlock = "70000000";
  assert.equal(await resolve(AERO_USDC_POOL.address), "unresolved");
  assert.equal(deployment.scans.length, 1);

  needBlock = "70000010";
  assert.equal(await resolve(AERO_USDC_POOL.address), "resolved");
  assert.deepEqual(deployment.scans.map((scan) => scan.fromBlock), [52688310n, 70_000_001n]);
  needBlock = null;
});
