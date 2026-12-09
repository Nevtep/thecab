import assert from "node:assert/strict";
import test from "node:test";

import type { LiveSnapshot, LiveSnapshotResult } from "@/server/live/snapshot";
import { detectProtocolPositions } from "@/server/protocol-positions/detectProtocolPositions";

const WALLET = "0x00000000000000000000000000000000000000aa";
const NPM = "0x4857db576ee0e45f10525ec59527bfd10beec60b";
const GAUGE = "0x00000000000000000000000000000000000000c1";
const WETH = "0x4200000000000000000000000000000000000006";
const CBBTC = "0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf";

function position(tokenId: string, overrides: Record<string, unknown> = {}) {
  return {
    chainId: 8453, protocolVersion: "aero", positionManager: NPM, tokenId,
    custody: "wallet", gauge: null, pool: "0x00000000000000000000000000000000000000b1",
    token0: WETH, token1: CBBTC, tickSpacing: 10, tickLower: -100, tickUpper: 100, liquidity: "1000",
    currentTick: 0, amount0: "1", amount1: "1", inRange: true, closed: false, pendingFees: null, pendingEmissionsRaw: null, reasonCodes: [],
    valuation: {
      tokenId, principalUsd: 150, pendingFeesUsd: null, reasonCodes: [],
      tokens: [
        { token: WETH, amountRaw: "1", amount: 2, valueUsd: 100 },
        { token: CBBTC, amountRaw: "1", amount: 0.5, valueUsd: 50 },
      ],
    },
    ...overrides,
  };
}

function snapshot(overrides: Partial<LiveSnapshot> = {}): LiveSnapshot {
  return {
    chainId: 8453, walletAddress: WALLET, blockNumber: "1", blockTimestamp: null, capturedAt: "2026-12-06T00:00:00.000Z",
    positions: [], locks: [], coverage: "full", reasonCodes: [], ...overrides,
  } as LiveSnapshot;
}

const deps = (result: LiveSnapshotResult) => ({
  getSnapshot: async () => result,
  getTokenMetadata: async (address: string) => ({ symbol: address === WETH ? "WETH" : "cbBTC", decimals: address === WETH ? 18 : 8 }),
});
const run = (result: LiveSnapshotResult) =>
  detectProtocolPositions({ walletAddress: WALLET, chainId: 8453, now: new Date("2026-12-06T00:00:10.000Z") }, deps(result) as never);

test("wallet-held and gauge-staked Aero positions are both manual deposits; custody only changes the status", async () => {
  const result = await run({
    status: "ok", source: "live", ageSeconds: 0,
    snapshot: snapshot({ positions: [position("11"), position("22", { custody: "gauge", gauge: GAUGE })] as never }),
  });
  const rows = result.block.rows;
  assert.deepEqual(rows.map((r) => [r.tokenId, r.family, r.status]).sort(), [["11", "manual_deposit", "active"], ["22", "manual_deposit", "staked"]]);
  const row = rows.find((r) => r.tokenId === "11")!;
  assert.equal(row.valueUsd, 150);
  assert.equal(row.valueStatus, "current");
  assert.equal(row.primaryTokenSymbol, "WETH");
  assert.equal(row.primaryTokenAmount, 2);
  assert.equal(row.metadata.isInRange, true);
  assert.equal(result.block.source, "recent_provider_data");
  assert.equal(result.block.coverageStatus, "full");
  assert.equal(result.artifacts.manualCurrentState?.positions.length, 2);
});

test("closed positions produce no row and an unpriced position keeps a null value instead of zero", async () => {
  const unpriced = position("33", { valuation: { tokenId: "33", principalUsd: null, pendingFeesUsd: null, reasonCodes: ["price_unavailable:x"], tokens: [{ token: WETH, amountRaw: "1", amount: 2, valueUsd: null }, { token: CBBTC, amountRaw: "1", amount: 0.5, valueUsd: 50 }] } });
  const result = await run({
    status: "ok", source: "live", ageSeconds: 0,
    snapshot: snapshot({ positions: [position("44", { closed: true, liquidity: "0" }), unpriced] as never }),
  });
  assert.equal(result.block.rows.length, 1);
  const row = result.block.rows[0];
  assert.equal(row.tokenId, "33");
  assert.equal(row.valueUsd, null);
  assert.equal(row.valueStatus, "unavailable");
  assert.equal(row.coverageStatus, "partial");
  assert.equal(result.block.coverageStatus, "partial");
  assert.ok(result.block.coverageReasonCodes?.includes("protocolValuationPartial"));
});

test("locks become governance rows without a fabricated value and managed escrows are skipped", async () => {
  const lock = (tokenId: string, state: string) => ({ chainId: 8453, protocolVersion: "aero", votingEscrow: "0x00000000000000000000000000000000000000e1", tokenId, lockedAmountRaw: null, endTimestamp: "1800000000", isPermanent: false, votingPowerRaw: null, state, expired: false, reasonCodes: [] });
  const result = await run({ status: "ok", source: "live", ageSeconds: 0, snapshot: snapshot({ locks: [lock("7", "locked"), lock("8", "managed")] as never }) });
  assert.equal(result.block.rows.length, 1);
  assert.equal(result.block.rows[0].family, "governance_lock");
  assert.equal(result.block.rows[0].tokenId, "7");
  assert.equal(result.block.rows[0].valueUsd, null);
  assert.ok(result.block.rows[0].metadata.lockEndAt);
});

test("an unavailable live read is an explicit partial fallback with no rows", async () => {
  const result = await run({ status: "unavailable", error: "rpc_down" });
  assert.equal(result.block.source, "partial_fallback");
  assert.equal(result.block.coverageStatus, "partial");
  assert.equal(result.block.rows.length, 0);
  assert.equal(result.providerPartial, true);
  assert.equal(result.liveReadAgeSeconds, null);
});

test("a stale last-good snapshot is served but flagged as partial with its age", async () => {
  const result = await run({ status: "stale", source: "last_good", ageSeconds: 600, error: "rpc_down", snapshot: snapshot({ positions: [position("11")] as never }) });
  assert.equal(result.block.rows.length, 1);
  assert.equal(result.providerPartial, true);
  assert.equal(result.liveReadAgeSeconds, 600);
});

const LEGACY_AERO = "0x940181a94a35a4569e4529a3cdfb74e38fd98631";

test("a legacy normal lock is locked and valued with its own version's AERO price", async () => {
  const lock = { chainId: 8453, protocolVersion: "aerodrome", votingEscrow: "0x00000000000000000000000000000000000000e1", tokenId: "7", lockedAmountRaw: (4n * 10n ** 18n).toString(), endTimestamp: "1800000000", isPermanent: false, votingPowerRaw: "1", state: "normal", expired: false, reasonCodes: [] };
  const result = await run({ status: "ok", source: "live", ageSeconds: 0, snapshot: snapshot({ locks: [lock] as never, tokenInfo: { [LEGACY_AERO]: { decimals: 18, price: { usd: 2, lastUpdatedAt: null } } } }) });
  const row = result.block.rows[0];
  assert.equal(row.status, "locked");
  assert.equal(row.valueUsd, 8);
  assert.equal(row.primaryTokenAmount, 4);
  assert.equal(row.primaryTokenAddress, LEGACY_AERO);
});

test("pending emissions and fees reach the rows and a shared gauge total is marked as such", async () => {
  const staked = (id: string, extra = {}) => position(id, { custody: "gauge", gauge: GAUGE, rewardToken: WETH, ...extra });
  const result = await run({
    status: "ok", source: "live", ageSeconds: 0,
    snapshot: snapshot({
      positions: [staked("1", { pendingEmissionsRaw: (10n ** 18n).toString() }), staked("2"), staked("3", { pendingEmissionsRaw: (2n * 10n ** 18n).toString() }), position("4", { pendingFees: { amount0: (10n ** 18n).toString(), amount1: "100000000" } })] as never,
      gaugeEmissions: [{ chainId: 8453, protocolVersion: "aero", gauge: GAUGE, rewardToken: WETH, amountRaw: (5n * 10n ** 18n).toString(), tokenIds: ["2", "3"] }],
    }),
  });
  const rewards = (id: string) => result.block.rows.find((r) => r.tokenId === id)?.pendingRewards?.map((r) => [r.kind, r.scope, r.amount]);
  assert.deepEqual(rewards("1"), [["emissions", "position", 1]]);
  assert.deepEqual(rewards("2"), [["emissions", "gauge", 5]]);
  // Its own amount was read, so the gauge total that includes it is not listed again.
  assert.deepEqual(rewards("3"), [["emissions", "position", 2]]);
  assert.deepEqual(rewards("4"), [["fees", "position", 1], ["fees", "position", 1]]);
});

test("a stale block is partial, not current, and dated with the snapshot capture time", async () => {
  const result = await run({ status: "stale", source: "last_good", ageSeconds: 600, error: "rpc_down", snapshot: snapshot({ positions: [position("11")] as never }) });
  assert.equal(result.block.coverageStatus, "partial");
  assert.equal(result.block.rows[0].valueStatus, "estimated");
  assert.equal(result.block.summary.lastRefreshedAt, "2026-12-06T00:00:00.000Z");
});

test("two locks in one escrow keep their own rows", async () => {
  const lock = (tokenId: string) => ({ chainId: 8453, protocolVersion: "aero", votingEscrow: "0x00000000000000000000000000000000000000e1", tokenId, lockedAmountRaw: null, endTimestamp: "1800000000", isPermanent: false, votingPowerRaw: null, state: "normal", expired: false, reasonCodes: [] });
  const result = await run({ status: "ok", source: "live", ageSeconds: 0, snapshot: snapshot({ locks: [lock("7"), lock("8")] as never }) });
  assert.deepEqual(result.block.rows.map((r) => r.tokenId).sort(), ["7", "8"]);
});

test("live read and discovery failures keep their reason in the response", async () => {
  const result = await run({
    status: "ok", source: "live", ageSeconds: 0,
    snapshot: snapshot({ coverage: "partial", reasonCodes: ["staked_enumeration_incomplete:aero"], positions: [position("1", { reasonCodes: ["earned_unavailable"] })] as never }),
  });
  assert.ok(result.block.rows[0].coverageReasonCodes.includes("liveRewardsUnavailable"));
  assert.ok(result.block.coverageReasonCodes?.includes("liveDiscoveryIncomplete"));
  assert.ok(result.block.coverageReasonCodes?.includes("liveRewardsUnavailable"));
});


test("a lock says whether it is delegated to a Relay or never expires", async () => {
  const lock = (tokenId: string, extra: object) => ({
    protocolVersion: "aero", votingEscrow: WETH, tokenId, state: "locked", lockedAmountRaw: null, endTimestamp: "0", reasonCodes: [], ...extra,
  });
  const result = await run({
    status: "ok", source: "live", ageSeconds: 0,
    snapshot: snapshot({ locks: [lock("1", { isPermanent: true, relay: { address: WETH, name: "Autopilot" } }), lock("2", { isPermanent: false })] as never }),
  });

  assert.deepEqual(result.block.rows.map((row) => [row.tokenId, row.metadata.lockDelegated, row.metadata.lockPermanent]).sort(), [["1", true, true], ["2", false, false]]);
});
