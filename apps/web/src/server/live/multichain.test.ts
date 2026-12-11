import assert from "node:assert/strict";
import test from "node:test";

import { getWalletChainHoldings } from "./multichain";
import type { LiveSnapshot, LiveSnapshotResult } from "./snapshot";

const WALLET = "0x00000000000000000000000000000000000000a1";
const TOKEN_A = "0x00000000000000000000000000000000000000aa";
const TOKEN_B = "0x00000000000000000000000000000000000000bb";
const AERO = "0x3f5bf3edac59d650d8fdf9657a71f2f904a3a4ee";

function snapshot(chainId: number, extra: Partial<LiveSnapshot> = {}): LiveSnapshot {
  return {
    chainId, walletAddress: WALLET, blockNumber: "1", blockTimestamp: null, capturedAt: "2026-12-11T00:00:00.000Z",
    positions: [], locks: [], basicPositions: [], tokenInfo: {}, coverage: "full", reasonCodes: [], ...extra,
  };
}

const position = (chainId: number, tokenId: string, usd: number | null) => ({
  chainId, protocolVersion: "aero" as const, positionManager: "0x4857db576ee0e45f10525ec59527bfd10beec60b" as const, tokenId,
  custody: "wallet" as const, gauge: null, pool: "0x00000000000000000000000000000000000000cc" as const,
  token0: TOKEN_A as `0x${string}`, token1: TOKEN_B as `0x${string}`, tickSpacing: 100, tickLower: -100, tickUpper: 100,
  liquidity: "1", currentTick: 0, amount0: "1", amount1: "1", inRange: true, closed: false, pendingFees: null, pendingEmissionsRaw: null,
  reasonCodes: [], valuation: { tokenId, principalUsd: usd, pendingFeesUsd: null, tokens: [], reasonCodes: usd === null ? [`price_unavailable:${TOKEN_A}`] : [] },
});

test("positions and locks are listed per supported chain, each labeled with its chain", async () => {
  const result = await getWalletChainHoldings({ walletAddress: WALLET }, {
    getSnapshot: async ({ chainId }): Promise<LiveSnapshotResult> => ({
      status: "ok", source: "live", ageSeconds: 0,
      snapshot: chainId === 8453
        ? snapshot(8453, {
          positions: [position(8453, "7", 100)],
          locks: [{ chainId: 8453, protocolVersion: "aero", votingEscrow: "0xbf7977e1521e9a3032bf7243ee4712f311f13915", tokenId: "9",
            lockedAmountRaw: "2000000000000000000", endTimestamp: "0", isPermanent: true, votingPowerRaw: null, state: "locked", expired: false, reasonCodes: [] }],
          tokenInfo: { [AERO]: { decimals: 18, price: { usd: 1.5, lastUpdatedAt: null } } },
        })
        : chainId === 10 ? snapshot(10, { positions: [position(10, "3", 50)] }) : snapshot(chainId),
    }),
  });

  assert.deepEqual(result.chains.map((chain) => chain.chainId), [8453, 10, 1, 42161, 57073, 4663, 5042, 99901]);
  const base = result.chains[0]!;
  assert.equal(base.chainName, "Base");
  assert.equal(base.status, "live");
  assert.deepEqual(base.positions.map((item) => [item.chainId, item.tokenId, item.valueUsd]), [[8453, "7", 100]]);
  assert.deepEqual(base.locks.map((item) => [item.chainId, item.tokenId, item.valueUsd]), [[8453, "9", 3]]);
  assert.equal(base.valueUsd, 103);
  assert.equal(result.chains[1]!.valueUsd, 50);
  // The per-chain totals add up to the wallet total.
  assert.equal(result.totals.valueUsd, 153);
  assert.equal(result.totals.coverage, "full");
  assert.deepEqual(result.totals.unavailableChainIds, []);
});

test("a chain that does not answer is shown as unavailable without hiding the rest", async () => {
  const result = await getWalletChainHoldings({ walletAddress: WALLET }, {
    getSnapshot: async ({ chainId }): Promise<LiveSnapshotResult> => {
      if (chainId === 1) return { status: "unavailable", error: "ALCHEMY_RPC_HTTP_FAILED:503" };
      if (chainId === 10) throw new Error("boom");
      return { status: "ok", source: "live", ageSeconds: 0, snapshot: chainId === 8453 ? snapshot(8453, { positions: [position(8453, "7", 100)] }) : snapshot(chainId) };
    },
  });

  const byId = new Map(result.chains.map((chain) => [chain.chainId, chain]));
  assert.equal(result.chains.length, 8);
  assert.equal(byId.get(1)!.status, "unavailable");
  assert.deepEqual(byId.get(1)!.reasonCodes, ["chain_unavailable"]);
  assert.equal(byId.get(1)!.valueUsd, null);
  assert.equal(byId.get(10)!.status, "unavailable");
  assert.equal(byId.get(8453)!.positions.length, 1);
  assert.equal(result.totals.valueUsd, 100);
  assert.equal(result.totals.coverage, "partial");
  assert.deepEqual(result.totals.unavailableChainIds, [10, 1]);
});

test("a stale chain keeps its last values with their age, and an unpriced position leaves its chain total unknown", async () => {
  const result = await getWalletChainHoldings({ walletAddress: WALLET }, {
    getSnapshot: async ({ chainId }): Promise<LiveSnapshotResult> => chainId === 8453
      ? { status: "stale", source: "last_good", ageSeconds: 600, error: "timeout", snapshot: snapshot(8453, { positions: [position(8453, "7", 100)] }) }
      : { status: "ok", source: "live", ageSeconds: 0, snapshot: chainId === 10 ? snapshot(10, { positions: [position(10, "3", null)], coverage: "partial" }) : snapshot(chainId) },
  });

  const base = result.chains[0]!;
  assert.equal(base.status, "stale");
  assert.equal(base.ageSeconds, 600);
  assert.equal(base.valueUsd, 100);
  assert.equal(result.chains[1]!.valueUsd, null);
  assert.equal(result.totals.valueUsd, 100);
  assert.equal(result.totals.coverage, "partial");
});

const lock = (tokenId: string, state: "locked" | "managed", protocolVersion: "aero" | "aerodrome" = "aero") => ({
  chainId: 8453, protocolVersion, votingEscrow: "0xbf7977e1521e9a3032bf7243ee4712f311f13915" as const, tokenId,
  lockedAmountRaw: "1000000000000000000", endTimestamp: "0", isPermanent: true, votingPowerRaw: null, state, expired: false, reasonCodes: [],
});

test("a managed escrow is not one of the wallet's locks and is left out of its total", async () => {
  const result = await getWalletChainHoldings({ walletAddress: WALLET }, {
    getSnapshot: async ({ chainId }): Promise<LiveSnapshotResult> => ({
      status: "ok", source: "live", ageSeconds: 0,
      snapshot: chainId === 8453
        ? snapshot(8453, { locks: [lock("9", "locked"), lock("10", "managed")], tokenInfo: { [AERO]: { decimals: 18, price: { usd: 2, lastUpdatedAt: null } } } })
        : snapshot(chainId),
    }),
  });
  assert.deepEqual(result.chains[0]!.locks.map((item) => item.tokenId), ["9"]);
  assert.equal(result.chains[0]!.valueUsd, 2);
});

test("when discovery is incomplete the found items stay listed, but the chain total is unknown and not counted", async () => {
  const result = await getWalletChainHoldings({ walletAddress: WALLET }, {
    getSnapshot: async ({ chainId }): Promise<LiveSnapshotResult> => ({
      status: "ok", source: "live", ageSeconds: 0,
      snapshot: chainId === 10
        ? snapshot(10, { positions: [position(10, "3", 50)], coverage: "partial", reasonCodes: ["gauge_discovery_incomplete:aero"] })
        : chainId === 8453 ? snapshot(8453, { positions: [position(8453, "7", 100)] }) : snapshot(chainId),
    }),
  });
  const optimism = result.chains[1]!;
  assert.deepEqual(optimism.positions.map((item) => [item.tokenId, item.valueUsd]), [["3", 50]]);
  assert.equal(optimism.valueUsd, null);
  assert.equal(result.totals.valueUsd, 100);
  assert.equal(result.totals.coverage, "partial");
});

test("positions keep their manager and locks their protocol generation", async () => {
  const result = await getWalletChainHoldings({ walletAddress: WALLET }, {
    getSnapshot: async ({ chainId }): Promise<LiveSnapshotResult> => ({
      status: "ok", source: "live", ageSeconds: 0,
      snapshot: chainId === 8453 ? snapshot(8453, { positions: [position(8453, "7", 1)], locks: [lock("9", "locked", "aerodrome")] }) : snapshot(chainId),
    }),
  });
  assert.equal(result.chains[0]!.positions[0]!.positionManager, "0x4857db576ee0e45f10525ec59527bfd10beec60b");
  assert.equal(result.chains[0]!.locks[0]!.protocolVersion, "aerodrome");
});
