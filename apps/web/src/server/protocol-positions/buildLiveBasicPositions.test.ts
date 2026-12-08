import assert from "node:assert/strict";
import test from "node:test";

import type { LiveSnapshot } from "@/server/live/snapshot";
import { buildLiveProtocolPositions } from "./buildLiveProtocolPositions";

const TOKEN0 = "0x00000000000000000000000000000000000000d1";
const TOKEN1 = "0x00000000000000000000000000000000000000d2";
const POOL = "0x00000000000000000000000000000000000000b1";
const AERO = "0x3f5bf3edac59d650d8fdf9657a71f2f904a3a4ee";

function snapshot(price1: number | null): LiveSnapshot {
  return {
    chainId: 8453, walletAddress: "0x00000000000000000000000000000000000000a1", blockNumber: "1", blockTimestamp: null,
    capturedAt: "2026-12-07T00:00:00.000Z", positions: [], locks: [], strategies: [], coverage: "full", reasonCodes: [],
    basicPositions: [{
      pool: POOL, gauge: "0x00000000000000000000000000000000000000c1", stable: false, token0: TOKEN0, token1: TOKEN1,
      stakedSharesRaw: "90", walletSharesRaw: "10", amount0Raw: "100", amount1Raw: "5",
      pendingEmissionsRaw: "7", fees0Raw: "3", fees1Raw: "4",
    }],
    tokenInfo: {
      [AERO]: { decimals: 0, price: null },
      [TOKEN0]: { decimals: 0, price: { usd: 2, lastUpdatedAt: null } },
      [TOKEN1]: { decimals: 0, price: price1 === null ? null : { usd: price1, lastUpdatedAt: null } },
    },
  };
}
const tokenMetadata = new Map([[TOKEN0, { symbol: "AERO", decimals: 0 }], [TOKEN1, { symbol: "USDC", decimals: 0 }]]);

test("a basic position is a manual deposit row with its live amounts, value and full range", () => {
  const built = buildLiveProtocolPositions({ snapshot: snapshot(10), tokenMetadata });
  const [row] = built.rows;

  assert.equal(row?.family, "manual_deposit");
  assert.equal(row?.status, "staked");
  assert.equal(row?.valueUsd, 250);
  assert.deepEqual([row?.primaryTokenAmount, row?.secondaryTokenAmount], [100, 5]);
  assert.equal((row?.primaryTokenValueUsd ?? 0) + (row?.secondaryTokenValueUsd ?? 0), row?.valueUsd);
  assert.equal(row?.metadata.isFullRange, true);
  assert.equal(row?.tokenId, null);
  assert.equal(row?.coverageStatus, "full");
  assert.deepEqual(row?.pendingRewards?.map((reward) => [reward.kind, reward.amount]), [["emissions", 7], ["fees", 3], ["fees", 4]]);
  // Basic positions never feed the concentrated-position history artifacts.
  assert.equal(built.artifacts, null);
});

test("an unpriced leg leaves the basic position value unavailable", () => {
  const [row] = buildLiveProtocolPositions({ snapshot: snapshot(null), tokenMetadata }).rows;

  assert.equal(row?.valueUsd, null);
  assert.equal(row?.valueStatus, "unavailable");
  assert.equal(row?.coverageStatus, "partial");
});
