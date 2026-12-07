import assert from "node:assert/strict";
import test from "node:test";

import { encodeFunctionResult, parseAbi } from "viem";

import { getSqrtRatioAtTick } from "./clMath";
import { clearGaugeCacheForTests, readLivePositions, simulatePendingFees } from "./positions";
import type { LiveCall, LiveCallResult } from "./multicall";

const WALLET = "0x00000000000000000000000000000000000000aa";
const NPM_LEGACY = "0x827922686190790b37229fd06084350E74485b72";
const NPM_NEW = "0x4857DB576eE0e45F10525eC59527BfD10beeC60b";
const VOTER = "0x16613524e02ad97eDfeF371bC883F2F5d6C480A5";
const FACTORY = "0x00000000000000000000000000000000000fac70";
const POOL = "0x0000000000000000000000000000000000000b01";
const GAUGE = "0x0000000000000000000000000000000000000c01";
const T0 = "0x0000000000000000000000000000000000000d00";
const T1 = "0x0000000000000000000000000000000000000d01";
const ok = (value: unknown): LiveCallResult => ({ status: "success", value });
const fail: LiveCallResult = { status: "failure", reason: "call_reverted" };

type World = { walletTokens?: bigint[]; staked?: bigint[]; liquidity?: bigint; tick?: number; revertEarned?: boolean; walletLevelEarnedOnly?: boolean };

function position(liquidity: bigint) {
  return [0n, "0x0", T0, T1, 100, -1000, 1000, liquidity, 0n, 0n, 0n, 0n];
}

function fakeMulticall(world: World) {
  const liquidity = world.liquidity ?? 10n ** 18n;
  const sqrt = getSqrtRatioAtTick(world.tick ?? 0);
  return async ({ calls }: { calls: LiveCall[] }) => calls.map((c): LiveCallResult => {
    const target = c.target.toLowerCase();
    switch (c.functionName) {
      case "balanceOf": return target === NPM_LEGACY.toLowerCase() ? ok(BigInt((world.walletTokens ?? []).length)) : ok(0n);
      case "tokenOfOwnerByIndex": return ok((world.walletTokens ?? [])[Number(c.args?.[1])]);
      case "length": return ok(1n);
      case "pools": return ok(POOL);
      case "gauges": return ok(GAUGE);
      case "allPoolsLength": return ok(1n);
      case "allPools": return ok(POOL);
      case "gauge": return ok(GAUGE);
      case "nft": return ok(NPM_LEGACY);
      case "rewardToken": return ok(T0);
      case "stakedValues": return ok(world.staked ?? []);
      case "factory": return ok(FACTORY);
      case "positions": return ok(position(liquidity));
      case "getPool": return ok(POOL);
      case "slot0": return ok([sqrt, world.tick ?? 0, 0, 1, 1, true]);
      case "feeGrowthGlobal0X128": case "feeGrowthGlobal1X128": return ok(0n);
      case "earned":
        if (world.revertEarned) return fail;
        if (c.args?.length === 1) return ok(7n * 10n ** 18n); // wallet-level (Aero new gauges)
        return world.walletLevelEarnedOnly ? fail : ok(5n * 10n ** 18n);
      default: throw new Error(`unexpected ${c.functionName} on ${target} ${NPM_NEW}${VOTER}`);
    }
  });
}

const noFeeRpc = (async () => { throw new Error("rpc disabled"); }) as never;

test("wallet-held and gauge-staked positions are both enumerated with custody and emissions", async () => {
  clearGaugeCacheForTests();
  const result = await readLivePositions({
    chainId: 8453, walletAddress: WALLET, block: 1n,
    multicall: fakeMulticall({ walletTokens: [11n], staked: [22n] }) as never, rpc: noFeeRpc,
  });
  const byId = new Map(result.positions.filter((p) => p.protocolVersion === "aerodrome").map((p) => [p.tokenId, p]));
  assert.equal(byId.get("11")?.custody, "wallet");
  assert.equal(byId.get("11")?.pendingEmissionsRaw, null);
  assert.deepEqual(byId.get("11")?.reasonCodes, ["pending_fees_unavailable"]); // oracle unavailable is visible, never 0
  assert.equal(byId.get("22")?.custody, "gauge");
  assert.equal(byId.get("22")?.gauge?.toLowerCase(), GAUGE);
  assert.equal(byId.get("22")?.pendingEmissionsRaw, (5n * 10n ** 18n).toString());
  assert.equal(byId.get("22")?.inRange, true);
  assert.equal(byId.get("22")?.pendingFees, null);
});

test("a staked position the wallet never held is found without history, and an earned revert is explicit", async () => {
  clearGaugeCacheForTests();
  const result = await readLivePositions({
    chainId: 8453, walletAddress: WALLET, block: 1n,
    multicall: fakeMulticall({ staked: [33n], revertEarned: true }) as never, rpc: noFeeRpc,
  });
  const p = result.positions.find((x) => x.tokenId === "33");
  assert.equal(p?.custody, "gauge");
  assert.equal(p?.pendingEmissionsRaw, null);
  assert.deepEqual(p?.reasonCodes, ["earned_unavailable"]);
});

test("gauges are discovered from the pool factory even when the Voter registry is unusable", async () => {
  clearGaugeCacheForTests();
  const base = fakeMulticall({ staked: [22n] });
  const noVoter = (async (args: { calls: LiveCall[] }) => base({ calls: args.calls }).then((rs) => rs.map((r, i) => (["length", "pools", "gauges"].includes(args.calls[i].functionName) ? fail : r)))) as never;
  const result = await readLivePositions({ chainId: 8453, walletAddress: WALLET, block: 1n, multicall: noVoter, rpc: noFeeRpc });
  assert.equal(result.positions.find((p) => p.tokenId === "22")?.custody, "gauge");
});

test("wallet-level earned is used only when the wallet has a single position in that gauge", async () => {
  clearGaugeCacheForTests();
  const single = await readLivePositions({ chainId: 8453, walletAddress: WALLET, block: 1n, multicall: fakeMulticall({ staked: [22n], walletLevelEarnedOnly: true }) as never, rpc: noFeeRpc });
  assert.equal(single.positions.find((p) => p.tokenId === "22")?.pendingEmissionsRaw, (7n * 10n ** 18n).toString());
  clearGaugeCacheForTests();
  const shared = await readLivePositions({ chainId: 8453, walletAddress: WALLET, block: 1n, multicall: fakeMulticall({ staked: [22n, 23n], walletLevelEarnedOnly: true }) as never, rpc: noFeeRpc });
  for (const id of ["22", "23"]) {
    const p = shared.positions.find((x) => x.tokenId === id);
    assert.equal(p?.pendingEmissionsRaw, null);
    assert.deepEqual(p?.reasonCodes, ["earned_shared_across_gauge_positions"]);
  }
});

test("zero liquidity is closed and out of range detects both sides", async () => {
  clearGaugeCacheForTests();
  const closed = await readLivePositions({ chainId: 8453, walletAddress: WALLET, block: 1n, multicall: fakeMulticall({ staked: [1n], liquidity: 0n }) as never, rpc: noFeeRpc });
  assert.equal(closed.positions.find((p) => p.tokenId === "1")?.closed, true);
  clearGaugeCacheForTests();
  const above = await readLivePositions({ chainId: 8453, walletAddress: WALLET, block: 1n, multicall: fakeMulticall({ staked: [1n], tick: 2000 }) as never, rpc: noFeeRpc });
  const p = above.positions.find((x) => x.tokenId === "1");
  assert.equal(p?.inRange, false);
  assert.equal(p?.amount0, "0");
  clearGaugeCacheForTests();
  const below = await readLivePositions({ chainId: 8453, walletAddress: WALLET, block: 1n, multicall: fakeMulticall({ staked: [1n], tick: -2000 }) as never, rpc: noFeeRpc });
  assert.equal(below.positions.find((x) => x.tokenId === "1")?.amount1, "0");
});

test("more positions than the limit are truncated with a visible coverage reason", async () => {
  clearGaugeCacheForTests();
  const result = await readLivePositions({
    chainId: 8453, walletAddress: WALLET, block: 1n, maxEnumeratedPositions: 2,
    multicall: fakeMulticall({ walletTokens: [1n, 2n, 3n, 4n] }) as never, rpc: noFeeRpc,
  });
  assert.equal(result.coverage, "partial");
  assert.ok(result.reasonCodes.includes("enumeration_limit_reached:aerodrome"));
  assert.equal(result.positions.filter((p) => p.protocolVersion === "aerodrome").length, 2);
});

test("an empty wallet yields no positions", async () => {
  clearGaugeCacheForTests();
  const result = await readLivePositions({ chainId: 8453, walletAddress: WALLET, block: 1n, multicall: fakeMulticall({}) as never, rpc: noFeeRpc });
  assert.deepEqual(result.positions, []);
});

const override = (world: World, patch: (call: LiveCall, result: LiveCallResult) => LiveCallResult) => {
  const base = fakeMulticall(world);
  return (async (args: { calls: LiveCall[] }) => (await base(args)).map((r, i) => patch(args.calls[i], r))) as never;
};
const read = (multicall: never) => readLivePositions({ chainId: 8453, walletAddress: WALLET, block: 1n, multicall, rpc: noFeeRpc });

test("every failed enumeration or discovery lookup lowers coverage with its own reason", async () => {
  const cases: Array<[string, string]> = [
    ["tokenOfOwnerByIndex", "wallet_enumeration_incomplete:aerodrome"],
    ["stakedValues", "staked_enumeration_incomplete:aerodrome"],
    ["gauge", "gauge_discovery_incomplete:aerodrome"],
    ["rewardToken", "reward_token_unavailable:aerodrome"],
  ];
  for (const [functionName, reason] of cases) {
    clearGaugeCacheForTests();
    const world: World = { walletTokens: [11n], staked: functionName === "rewardToken" ? [22n] : [] };
    const result = await read(override(world, (c, r) => (c.functionName === functionName ? fail : r)));
    assert.equal(result.coverage, "partial", functionName);
    assert.ok(result.reasonCodes.includes(reason), `${functionName}: ${result.reasonCodes.join()}`);
  }
});

test("a gauge created after the first read is discovered once the recheck is due", async (t) => {
  let clock = Date.now();
  t.mock.method(Date, "now", () => clock);
  clearGaugeCacheForTests();
  let created = false;
  const mc = override({ staked: [22n] }, (c, r) => (c.functionName === "gauge" && !created ? ok("0x0000000000000000000000000000000000000000") : r));
  assert.equal((await read(mc)).positions.length, 0);
  created = true;
  clock += 5 * 60 * 1000;
  assert.ok((await read(mc)).positions.some((p) => p.tokenId === "22"));
});

test("an unreadable position still counts for the shared total, which is kept unsplit", async () => {
  clearGaugeCacheForTests();
  const result = await read(override({ staked: [22n, 23n], walletLevelEarnedOnly: true }, (c, r) => (c.functionName === "positions" && c.args?.[0] === 23n ? fail : r)));
  assert.equal(result.positions.find((p) => p.tokenId === "22")?.pendingEmissionsRaw, null);
  const shared = result.gaugeEmissions?.find((g) => g.protocolVersion === "aerodrome");
  assert.equal(shared?.amountRaw, (7n * 10n ** 18n).toString());
  assert.deepEqual(shared?.tokenIds, ["22", "23"]);
  assert.ok(result.reasonCodes.includes("earned_shared_across_gauge_positions:aerodrome"));
});

test("a failed wallet balance read still returns gauge-custodied positions", async () => {
  clearGaugeCacheForTests();
  const result = await read(override({ staked: [22n] }, (c, r) => (c.functionName === "balanceOf" ? fail : r)));
  assert.ok(result.positions.some((p) => p.tokenId === "22" && p.custody === "gauge"));
  assert.ok(result.reasonCodes.includes("wallet_enumeration_unavailable:aerodrome"));
});

test("emissions are still read when the pool cannot be resolved, and range needs only slot0", async () => {
  clearGaugeCacheForTests();
  const noPool = await read(override({ staked: [22n] }, (c, r) => (c.functionName === "getPool" ? fail : r)));
  assert.equal(noPool.positions.find((p) => p.tokenId === "22")?.pendingEmissionsRaw, (5n * 10n ** 18n).toString());
  clearGaugeCacheForTests();
  const noFeeGrowth = await read(override({ staked: [22n] }, (c, r) => (c.functionName.startsWith("feeGrowth") ? fail : r)));
  assert.equal(noFeeGrowth.positions.find((p) => p.tokenId === "22")?.inRange, true);
});

test("pending fees are what collect returns minus the principal the simulated decrease reports", async () => {
  const abi = parseAbi([
    "function collect((uint256 tokenId,address recipient,uint128 amount0Max,uint128 amount1Max)) returns (uint256 amount0,uint256 amount1)",
    "function decreaseLiquidity((uint256 tokenId,uint128 liquidity,uint256 amount0Min,uint256 amount1Min,uint256 deadline)) returns (uint256 amount0,uint256 amount1)",
    "function multicall(bytes[] data) returns (bytes[] results)",
  ]);
  const rpc = (async () => encodeFunctionResult({ abi, functionName: "multicall", result: [
    encodeFunctionResult({ abi, functionName: "decreaseLiquidity", result: [30n, 40n] }),
    encodeFunctionResult({ abi, functionName: "collect", result: [130n, 240n] }),
  ] })) as never;
  const fees = await simulatePendingFees({ chainId: 8453, block: 1n, owner: WALLET, positionManager: NPM_LEGACY, tokenId: 1n, rpc });
  assert.deepEqual(fees, { amount0: "100", amount1: "200" });
});

// New Aero CL gauges have no rewardToken(): on-chain claims mint the new AERO to the wallet for
// exactly the earned(wallet) amount (txs 0x53bd1521…, 0xe6993633…).
test("emissions of a new Aero gauge without rewardToken() are denominated in the new AERO", async () => {
  clearGaugeCacheForTests();
  const result = await read(override({ staked: [22n], walletLevelEarnedOnly: true }, (c, r) => {
    if (c.functionName === "nft") return ok(NPM_NEW);
    if (c.functionName === "rewardToken") return fail;
    return r;
  }));
  const staked = result.positions.find((p) => p.protocolVersion === "aero" && p.tokenId === "22");
  assert.equal(staked?.pendingEmissionsRaw, (7n * 10n ** 18n).toString());
  assert.equal(staked?.rewardToken?.toLowerCase(), "0x3f5bf3edac59d650d8fdf9657a71f2f904a3a4ee");
  assert.deepEqual(staked?.reasonCodes, []);
  assert.ok(!result.reasonCodes.includes("reward_token_unavailable:aero"));
});
