import assert from "node:assert/strict";
import test from "node:test";
import { encodeAbiParameters, stringToHex, type Address } from "viem";

import { readLiveBasicPositions } from "./basicPools";
import type { LiveCall, LiveCallResult } from "./multicall";

const WALLET = "0x00000000000000000000000000000000000000a1";
const POOL = "0x00000000000000000000000000000000000000b1" as Address;
const GAUGE = "0x00000000000000000000000000000000000000c1" as Address;
const TOKEN0 = "0x00000000000000000000000000000000000000d1";
const TOKEN1 = "0x00000000000000000000000000000000000000d2";

function multicallOf(values: Record<string, unknown>) {
  return async ({ calls }: { calls: LiveCall[] }): Promise<LiveCallResult[]> => calls.map((call) => {
    const kind = call.target === POOL ? "pool" : call.target === GAUGE ? "gauge" : "registry";
    const key = `${kind}.${call.functionName}`;
    return key in values ? { status: "success", value: values[key] } : { status: "failure", reason: "call_reverted" };
  });
}

const chain = {
  "pool.token0": TOKEN0,
  "pool.token1": TOKEN1,
  "pool.getReserves": [1_000_000n, 500_000n, 0n],
  "pool.totalSupply": 1_000n,
  "pool.balanceOf": 10n,
  "gauge.balanceOf": 90n,
  "gauge.earned": 7n,
};
const rpc = (async () => encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }], [3n, 4n])) as never;
const input = { chainId: 8453, walletAddress: WALLET, block: 1n };

test("a basic position is the wallet share of the reserves, counting staked and unstaked shares", async () => {
  const result = await readLiveBasicPositions(input, {
    listCandidates: async () => [{ pool: POOL, gauge: GAUGE, stable: false }],
    multicall: multicallOf(chain),
    rpc,
  });

  assert.deepEqual(result.reasonCodes, []);
  assert.deepEqual(result.positions, [{
    pool: POOL, gauge: GAUGE, stable: false, token0: TOKEN0, token1: TOKEN1,
    stakedSharesRaw: "90", walletSharesRaw: "10",
    amount0Raw: "100000", amount1Raw: "50000",
    pendingEmissionsRaw: "7", fees0Raw: "3", fees1Raw: "4",
  }]);
});

test("a pool the wallet holds no shares of is not a position", async () => {
  const result = await readLiveBasicPositions(input, {
    listCandidates: async () => [{ pool: POOL, gauge: GAUGE, stable: false }],
    multicall: multicallOf({ ...chain, "pool.balanceOf": 0n, "gauge.balanceOf": 0n }),
    rpc,
  });

  assert.deepEqual(result, { positions: [], reasonCodes: [] });
});

test("a failed read is reported and never turned into a value", async () => {
  const withoutStaked: Record<string, unknown> = { ...chain };
  delete withoutStaked["gauge.balanceOf"];
  const failedShares = await readLiveBasicPositions(input, {
    listCandidates: async () => [{ pool: POOL, gauge: GAUGE, stable: false }],
    multicall: multicallOf(withoutStaked),
    rpc,
  });
  const failedList = await readLiveBasicPositions(input, {
    listCandidates: async () => {
      throw new Error("db down");
    },
  });

  assert.deepEqual(failedShares, { positions: [], reasonCodes: ["basic_position_read_incomplete"] });
  assert.deepEqual(failedList, { positions: [], reasonCodes: ["basic_position_discovery_unavailable"] });
});

const GAUGE_FACTORY = "0x00000000000000000000000000000000000000f1";
const NONE = "0x0000000000000000000000000000000000000000";
const onChain = {
  ...chain,
  "pool.POOL_TYPE": stringToHex("V2_VOLATILE", { size: 32 }),
  "registry.gaugeFactories": [GAUGE_FACTORY],
  "registry.factoryToGauges": [GAUGE],
  "registry.gaugeToTarget": POOL,
  "registry.targetToFactory": GAUGE_FACTORY,
  "registry.targetToGauge": GAUGE,
};
const holding = (...tokens: string[]) => async () => ({
  result: tokens.map((token_address) => ({ token_address })),
  truncated: false,
  failedBalanceCount: 0,
});
const found = (result: Awaited<ReturnType<typeof readLiveBasicPositions>>) =>
  result.positions.map((p) => [p.pool, p.gauge, p.stakedSharesRaw, p.walletSharesRaw]);

test("a registered pool share token held by the wallet is a basic position, read from the chain only", async () => {
  const result = await readLiveBasicPositions(input, {
    listHeldTokens: holding(POOL),
    multicall: multicallOf({ ...onChain, "registry.gaugeFactories": [], "registry.targetToGauge": NONE }),
    rpc,
  });

  assert.deepEqual(result.reasonCodes, []);
  assert.deepEqual(found(result), [[POOL, null, "0", "10"]]);
});

test("a token the protocol registry does not know is never a position", async () => {
  const result = await readLiveBasicPositions(input, {
    listHeldTokens: holding(POOL),
    multicall: multicallOf({ ...onChain, "registry.gaugeFactories": [], "registry.targetToFactory": NONE }),
    rpc,
  });

  assert.deepEqual(result, { positions: [], reasonCodes: [] });
});

test("a fully staked pool is found through its gauge, since the wallet holds no share token", async () => {
  const result = await readLiveBasicPositions(input, {
    listHeldTokens: holding(),
    multicall: multicallOf({ ...onChain, "pool.balanceOf": 0n }),
    rpc,
  });

  assert.deepEqual(found(result), [[POOL, GAUGE, "90", "0"]]);
});

test("an incomplete holdings read is reported", async () => {
  const result = await readLiveBasicPositions(input, {
    listHeldTokens: async () => ({ result: [], truncated: true, failedBalanceCount: 0 }),
    multicall: multicallOf(onChain),
    rpc,
  });

  assert.deepEqual(result.reasonCodes, ["basic_position_discovery_unavailable"]);
  assert.deepEqual(found(result), [[POOL, GAUGE, "90", "10"]]);
});

test("an unreadable gauge list is reported instead of showing no basic positions", async () => {
  const withoutRegistry: Record<string, unknown> = { ...onChain };
  delete withoutRegistry["registry.gaugeFactories"];
  const result = await readLiveBasicPositions(input, {
    listHeldTokens: holding(),
    multicall: multicallOf(withoutRegistry),
    rpc,
  });

  assert.deepEqual(result, { positions: [], reasonCodes: ["basic_position_discovery_unavailable"] });
});
