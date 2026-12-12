import assert from "node:assert/strict";
import test from "node:test";

import { NATIVE_TOKEN_ADDRESS } from "@/chains/chains";
import type { LiveSnapshot, LiveSnapshotResult } from "@/server/live/snapshot";

import { currentAssetQuantities } from "./live-quantities";

const WALLET = "0x00000000000000000000000000000000000000a1";
const WETH = "0x4200000000000000000000000000000000000006";
const CBBTC = "0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf";
const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const AERO = "0x3f5bf3edac59d650d8fdf9657a71f2f904a3a4ee";

function snapshot(extra: Partial<LiveSnapshot> = {}): LiveSnapshot {
  return {
    chainId: 8453, walletAddress: WALLET, blockNumber: "1", blockTimestamp: null, capturedAt: "2026-12-11T00:00:00.000Z",
    positions: [], locks: [], basicPositions: [], tokenInfo: {}, coverage: "full", reasonCodes: [], ...extra,
  };
}

const clPosition = (tokens: Array<{ token: string; amount: number | null; valueUsd: number | null }>, closed = false) => ({
  chainId: 8453, protocolVersion: "aero" as const, positionManager: "0x4857db576ee0e45f10525ec59527bfd10beec60b" as const, tokenId: "7",
  custody: "wallet" as const, gauge: null, pool: "0x00000000000000000000000000000000000000cc" as const,
  token0: CBBTC as `0x${string}`, token1: WETH as `0x${string}`, tickSpacing: 100, tickLower: -100, tickUpper: 100,
  liquidity: "1", currentTick: 0, amount0: "1", amount1: "1", inRange: true, closed, pendingFees: null, pendingEmissionsRaw: null,
  reasonCodes: [],
  valuation: {
    tokenId: "7", principalUsd: null, pendingFeesUsd: null, reasonCodes: [],
    tokens: tokens.map((item) => ({ token: item.token as `0x${string}`, amountRaw: "0", amount: item.amount, valueUsd: item.valueUsd })),
  },
});

const ok = (snap: LiveSnapshot): LiveSnapshotResult => ({ status: "ok", source: "live", snapshot: snap, ageSeconds: 0 });

test("FR-001: today's quantities are summed per underlying asset across positions, idle balances and locks", () => {
  const result = currentAssetQuantities({
    chainId: 8453,
    result: ok(snapshot({
      positions: [
        clPosition([{ token: CBBTC, amount: 0.5, valueUsd: 50_000 }, { token: WETH, amount: 2, valueUsd: 6_000 }]),
        clPosition([{ token: CBBTC, amount: 9, valueUsd: 9 }], true),
      ],
      walletBalances: { [WETH]: "1000000000000000000", [NATIVE_TOKEN_ADDRESS]: "500000000000000000", [USDC]: "2500000" },
      locks: [{ chainId: 8453, protocolVersion: "aero", votingEscrow: "0xbf7977e1521e9a3032bf7243ee4712f311f13915", tokenId: "9",
        lockedAmountRaw: "4000000000000000000", endTimestamp: "0", isPermanent: true, votingPowerRaw: null, state: "locked", expired: false, reasonCodes: [] }],
      tokenInfo: {
        [WETH]: { decimals: 18, price: { usd: 3_000, lastUpdatedAt: null } },
        [USDC]: { decimals: 6, price: { usd: 1, lastUpdatedAt: null } },
        [AERO]: { decimals: 18, price: { usd: 0.5, lastUpdatedAt: null } },
      },
    })),
    symbols: new Map([[USDC, "USDC"], [AERO, "AERO"]]),
  });

  assert.equal(result.asOf, "2026-12-11T00:00:00.000Z");
  assert.deepEqual(result.coverage, { state: "full", reasonCodes: [] });
  assert.deepEqual(result.assets.map(({ assetKey, label, quantity, valueUsd, assumptionCodes }) => ({ assetKey, label, quantity, valueUsd, assumptionCodes })), [
    { assetKey: "BTC", label: "BTC", quantity: 0.5, valueUsd: 50_000, assumptionCodes: ["cbbtc_as_btc_assumption"] },
    // LP WETH, idle WETH and native ETH together; the native coin is valued at its price token.
    { assetKey: "ETH", label: "ETH", quantity: 3.5, valueUsd: 10_500, assumptionCodes: [] },
    { assetKey: `token:${USDC}`, label: "USDC", quantity: 2.5, valueUsd: 2.5, assumptionCodes: [] },
    { assetKey: `token:${AERO}`, label: "AERO", quantity: 4, valueUsd: 2, assumptionCodes: [] },
  ]);
  assert.deepEqual(result.assets[1].tokens.map((token) => token.tokenAddress).sort(), [NATIVE_TOKEN_ADDRESS, WETH].sort());
});

test("FR-001: an amount with unknown decimals or price is not invented", () => {
  const result = currentAssetQuantities({
    chainId: 8453,
    result: ok(snapshot({ coverage: "partial", walletBalances: { [USDC]: "2500000" }, tokenInfo: {} })),
    symbols: new Map(),
  });
  assert.deepEqual(result.assets.map(({ quantity, valueUsd }) => ({ quantity, valueUsd })), [{ quantity: null, valueUsd: null }]);
  assert.deepEqual(result.coverage, { state: "partial", reasonCodes: ["wallet_result_live_partial", "wallet_result_quantity_unknown"] });
});

test("FR-001: a stale live read is dated, and a failed one leaves quantities unavailable", () => {
  const stale = currentAssetQuantities({
    chainId: 8453,
    result: { status: "stale", source: "last_good", snapshot: snapshot(), ageSeconds: 600, error: "rpc" },
    symbols: new Map(),
  });
  assert.deepEqual(stale.coverage, { state: "partial", reasonCodes: ["wallet_result_live_stale"] });
  const failed = currentAssetQuantities({ chainId: 8453, result: { status: "unavailable", error: "rpc" }, symbols: new Map() });
  assert.deepEqual(failed, { asOf: null, assets: [], coverage: { state: "unavailable", reasonCodes: ["wallet_result_live_unavailable"] } });
});

test("FR-001: balances carried from an earlier read date the quantities with the oldest read and are flagged stale", () => {
  const result = currentAssetQuantities({
    chainId: 8453,
    result: ok(snapshot({
      coverage: "partial",
      walletBalances: { [USDC]: "2500000" },
      walletBalancesAsOf: { [USDC]: "2026-12-10T08:00:00.000Z" },
      tokenInfo: { [USDC]: { decimals: 6, price: { usd: 1, lastUpdatedAt: null } } },
    })),
    symbols: new Map(),
  });
  assert.equal(result.asOf, "2026-12-10T08:00:00.000Z");
  assert.deepEqual(result.coverage, { state: "partial", reasonCodes: ["wallet_result_live_partial", "wallet_result_live_stale"] });
});
