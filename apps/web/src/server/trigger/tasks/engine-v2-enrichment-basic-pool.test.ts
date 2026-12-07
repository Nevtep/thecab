/** Pool-definition enrichment of Aero basic pools (S13). RPC answers are SYNTHETIC. */
import assert from "node:assert/strict";
import test, { mock } from "node:test";

import { encodeFunctionResult, parseAbi, decodeFunctionData, type Hex } from "viem";

import { AERO_USDC_POOL, basicPoolChain } from "@/server/protocols/aero/basicPoolChain";

type Row = Record<string, unknown>;

const inserted: Row[] = [];
let ethCall: (chainId: number, to: string, data: Hex) => Promise<Hex>;
mock.module("@/server/db/client", {
  namedExports: {
    getDb: () => ({
      select: () => ({ from: () => ({ where: () => ({ orderBy: () => ({ limit: async () => [] }) }) }) }),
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
      needType: "pool_definition", targetType: "pool", targetId: poolAddress, requestJson: { poolAddress },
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
      factory: "0x78589e876edcebdce72ee3436ab3c9ad3a7cef2d",
      type,
    };
    ethCall = basicPoolChain({ pools: [pool] }).ethCall;

    assert.equal(await resolve(pool.address), "resolved");
    assert.deepEqual(inserted.map((row) => row.stateJson), [{
      ...(inserted[0]!.stateJson as Row), token0: pool.token0, token1: pool.token1, tickSpacing: null, poolType,
    }]);
  });
}

test("a pool that no verified factory recorded stays unresolved", async () => {
  const chain = basicPoolChain({ pools: [{ ...AERO_USDC_POOL, factory: "0x9a9a000000000000000000000000000000000005" }] });
  ethCall = chain.ethCall;

  assert.equal(await resolve(AERO_USDC_POOL.address), "unresolved");
  assert.deepEqual(inserted, []);
});

test("a pool whose verification cannot be read fails the need instead of resolving it", async () => {
  const chain = basicPoolChain();
  ethCall = async (chainId, to, data) => {
    if (to.toLowerCase() !== AERO_USDC_POOL.address) throw new Error("RPC_UNAVAILABLE");
    return chain.ethCall(chainId, to, data);
  };

  assert.equal(await resolve(AERO_USDC_POOL.address), "failed");
  assert.deepEqual(inserted, []);
});

test("a pool that answers tickSpacing() is resolved as before, without Aero reads", async () => {
  const abi = parseAbi(["function tickSpacing() view returns (int24)"]);
  const chain = basicPoolChain();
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
});
