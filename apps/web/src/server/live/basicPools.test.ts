import assert from "node:assert/strict";
import test from "node:test";
import { encodeAbiParameters, encodeFunctionData, parseAbi, stringToHex, type Address } from "viem";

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

const NONE = "0x0000000000000000000000000000000000000000";
const onChain = {
  ...chain,
  "pool.POOL_TYPE": stringToHex("V2_VOLATILE", { size: 32 }),
  "registry.targetToGauge": GAUGE,
};
/** Answers Sugar's own two reads and leaves the rest to the chain fake. */
const withSugar = (values: Record<string, unknown>, rows: Array<{ id: bigint; lp: string }> | null) => {
  const base = multicallOf(values) as unknown as (args: { calls: Array<{ functionName: string; args?: unknown[] }> }) => Promise<unknown[]>;
  return (async (args: { calls: Array<{ functionName: string; args?: unknown[] }> }) => {
    const [first] = args.calls;
    if (first?.functionName === "count") return [rows ? { status: "success", value: 1n } : { status: "failure", reason: "call_reverted" }];
    if (first?.functionName === "positions") return [{ status: "success", value: rows }];
    return base(args);
  }) as never;
};
const found = (result: Awaited<ReturnType<typeof readLiveBasicPositions>>) =>
  result.positions.map((p) => [p.pool, p.gauge, p.stakedSharesRaw, p.walletSharesRaw]);

test("a pool Sugar names without a gauge is a basic position held in the wallet", async () => {
  const result = await readLiveBasicPositions(input, {
    multicall: withSugar({ ...onChain, "registry.targetToGauge": NONE }, [{ id: 0n, lp: POOL }]),
    rpc,
  });

  assert.deepEqual(result.reasonCodes, []);
  assert.deepEqual(found(result), [[POOL, null, "0", "10"]]);
});

test("a concentrated position is never read as a basic one", async () => {
  const result = await readLiveBasicPositions(input, { multicall: withSugar(onChain, [{ id: 5n, lp: POOL }]), rpc });

  assert.deepEqual(result, { positions: [], reasonCodes: [] });
});

test("a staked pool is read with its gauge", async () => {
  const result = await readLiveBasicPositions(input, {
    multicall: withSugar({ ...onChain, "pool.balanceOf": 0n }, [{ id: 0n, lp: POOL }]),
    rpc,
  });

  assert.deepEqual(found(result), [[POOL, GAUGE, "90", "0"]]);
});

test("an unreadable Sugar is reported instead of showing no basic positions", async () => {
  const result = await readLiveBasicPositions(input, { multicall: withSugar(onChain, null), rpc });

  assert.deepEqual(result, { positions: [], reasonCodes: ["basic_position_discovery_unavailable"] });
});

// Aero pools only have claimFees(recipient); the form without arguments reverts (seen on Base, 2026-12-09).
test("fees are simulated as a claim paid to the wallet itself", async () => {
  const claimToWallet = encodeFunctionData({ abi: parseAbi(["function claimFees(address) returns (uint256,uint256)"]), functionName: "claimFees", args: [WALLET] });
  const onlyWithRecipient = (async (_method: string, params: [{ data: string; from: string }]) => {
    if (params[0].data !== claimToWallet || params[0].from !== WALLET) throw new Error("execution reverted");
    return encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }], [3n, 4n]);
  }) as never;

  const result = await readLiveBasicPositions(input, {
    listCandidates: async () => [{ pool: POOL, gauge: GAUGE, stable: false }],
    multicall: multicallOf(chain),
    rpc: onlyWithRecipient,
  });

  assert.deepEqual([result.positions[0].fees0Raw, result.positions[0].fees1Raw], ["3", "4"]);
});
