import assert from "node:assert/strict";
import test from "node:test";

import { getSqrtRatioAtTick } from "./clMath";
import { clearGaugeCacheForTests, readLivePositions } from "./positions";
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
