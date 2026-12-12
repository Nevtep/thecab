import assert from "node:assert/strict";
import test from "node:test";

import { listProtocolContracts } from "@/server/protocols/registry";
import { getSqrtRatioAtTick } from "@/server/live/clMath";
import type { LiveSnapshot, LiveSnapshotResult } from "@/server/live/snapshot";
import type { OverviewProtocolPosition } from "@/server/protocol-positions/protocolPositions.types";

import { buildCapitalBreakEven } from "./capitalBreakEven";
import { compositionFromOverview } from "./capitalBreakEven.composition";

const BASE = 8453;
const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const TOK = "0x1111111111111111111111111111111111111111";
const MANAGER = "0x4857db576ee0e45f10525ec59527bfd10beec60b";
const NEW_AERO = listProtocolContracts({ chainId: BASE, role: "aero_token" }).find((entry) => entry.protocolVersion === "aero")!.address.toLowerCase();

const asset = (symbol: string, tokenAddress: string | null, balance: string, priceUsd: number | null, isHiddenByDefault = false) =>
  ({ symbol, tokenAddress, balance, priceUsd, isHiddenByDefault });
const row = (input: Partial<OverviewProtocolPosition>): OverviewProtocolPosition => ({
  positionKey: "k", chainId: BASE, walletAddress: "0xw", family: "manual_deposit", protocol: "aerodrome", label: "", status: "active",
  coverageStatus: "full", coverageReasonCodes: [], valueUsd: null, valueStatus: "current", valueUpdatedAt: null, primaryTokenSymbol: null,
  secondaryTokenSymbol: null, primaryTokenAddress: null, secondaryTokenAddress: null, primaryTokenAmount: null, secondaryTokenAmount: null,
  poolLabel: null, strategyLabel: null, governanceLabel: null, tokenId: null,
  metadata: { protocolSurface: null, wrapperAddress: null, positionContractAddress: null, poolAddress: null, lockEndAt: null, feeTierLabel: null, rangeLowerTick: null, rangeUpperTick: null, currentTick: null, isInRange: null, rangeLowerPrice: null, rangeUpperPrice: null, rangeQuoteTokenSymbol: null, rangeDisplayFractionDigits: null },
  ...input,
});
const live = (status: "ok" | "stale", positions: LiveSnapshot["positions"] = []): LiveSnapshotResult => {
  const snapshot = {
    chainId: BASE, walletAddress: "0xw", blockNumber: "1", blockTimestamp: null, capturedAt: "2026-12-11T00:00:00Z", positions, locks: [],
    tokenInfo: { [TOK]: { decimals: 18, price: { usd: 100, lastUpdatedAt: null } }, [USDC]: { decimals: 6, price: { usd: 1, lastUpdatedAt: null } } },
    coverage: "full", reasonCodes: [],
  } as unknown as LiveSnapshot;
  return status === "ok" ? { status: "ok", source: "live", snapshot, ageSeconds: 0 } : { status: "stale", source: "last_good", snapshot, ageSeconds: 99, error: "rpc" };
};

test("idle assets and locks make the composition; hidden assets stay out as in the Overview value", () => {
  const composition = compositionFromOverview({
    chainId: BASE,
    assets: [asset("TOK", TOK, "2", 100), asset("USDC", USDC, "500", 1), asset("SPAM", "0x3333333333333333333333333333333333333333", "9", 5, true)],
    rows: [row({ family: "governance_lock", valueUsd: 200, primaryTokenAddress: NEW_AERO, primaryTokenAmount: 100 })],
    live: live("ok"),
  });
  assert.deepEqual(composition.holdings, [{ token: TOK, quantity: 2 }, { token: USDC, quantity: 500 }]);
  assert.equal(composition.fixedUsd, 200);
  assert.deepEqual(composition.lockedAero, { quantity: 100, usd: 200 });
  assert.deepEqual(composition.reasonCodes, []);
});

test("a visible asset without a price or quantity keeps the wallet value partial", () => {
  const composition = compositionFromOverview({
    chainId: BASE,
    assets: [asset("NOPRICE", "0x4444444444444444444444444444444444444444", "3", null), asset("NODEC", "0x5555555555555555555555555555555555555555", "", 1)],
    rows: [],
    live: live("ok"),
  });
  assert.deepEqual(composition.holdings, []);
  assert.deepEqual(composition.reasonCodes, ["capital_wallet_quantity_unknown", "capital_wallet_value_unpriced_asset"]);
});

test("a liquidity position becomes its exact value curve from the live read", () => {
  const position = {
    chainId: BASE, positionManager: MANAGER, tokenId: "7", token0: TOK, token1: USDC, tickLower: -232000, tickUpper: -228000, liquidity: String(10n ** 21n),
    sqrtPriceX96: String(getSqrtRatioAtTick(-230270)), closed: false,
  } as unknown as LiveSnapshot["positions"][number];
  const composition = compositionFromOverview({
    chainId: BASE,
    assets: [],
    rows: [row({
      valueUsd: 1, tokenId: "7", primaryTokenAddress: TOK, secondaryTokenAddress: USDC, primaryTokenAmount: 1, secondaryTokenAmount: 1,
      primaryTokenValueUsd: 100, secondaryTokenValueUsd: 1,
      metadata: { ...row({}).metadata, positionContractAddress: MANAGER },
    })],
    live: live("ok", [position]),
  });
  assert.equal(composition.curves.length, 1);
  assert.equal(composition.curves[0].kind, "concentrated");
  assert.equal(composition.holdings.length, 0);
  assert.deepEqual(composition.unsolvable, []);
});

test("a position the live read does not carry keeps its value fixed and its assets get no figure", () => {
  const composition = compositionFromOverview({
    chainId: BASE,
    assets: [],
    rows: [row({ valueUsd: 500, tokenId: "9", primaryTokenAddress: TOK, secondaryTokenAddress: USDC, primaryTokenAmount: 2, secondaryTokenAmount: 300, primaryTokenValueUsd: 200, secondaryTokenValueUsd: 300 })],
    live: null,
  });
  assert.equal(composition.fixedUsd, 500);
  assert.deepEqual(composition.unsolvable.sort(), [TOK, USDC].sort());
  assert.deepEqual(composition.reasonCodes, ["capital_live_snapshot_unavailable", "capital_wallet_composition_unknown"]);
  const view = buildCapitalBreakEven({ chainId: BASE, netCapital: { usd: 900, reasonCodes: [], unavailable: false }, composition });
  assert.equal(view.rows[0].status, "unavailable");
  assert.ok(view.rows[0].reasonCodes.includes("capital_position_curve_unavailable"));
});

test("a stale live read is flagged, never used as a current price silently", () => {
  const composition = compositionFromOverview({ chainId: BASE, assets: [asset("TOK", TOK, "1", 100)], rows: [], live: live("stale") });
  assert.deepEqual(composition.reasonCodes, ["capital_live_snapshot_stale"]);
});

test("a full-range pool position follows its constant-product curve from the row's amounts", () => {
  const composition = compositionFromOverview({
    chainId: BASE,
    assets: [],
    rows: [row({
      valueUsd: 2000, primaryTokenAddress: TOK, secondaryTokenAddress: USDC, primaryTokenAmount: 10, secondaryTokenAmount: 1000,
      primaryTokenValueUsd: 1000, secondaryTokenValueUsd: 1000, metadata: { ...row({}).metadata, isFullRange: true },
    })],
    live: live("ok"),
  });
  assert.deepEqual(composition.curves, [{ kind: "full_range", token0: TOK, token1: USDC, amount0: 10, amount1: 1000 }]);
});

test("a stable pool (x3y+xy3=k) is not valued as a constant-product curve", () => {
  const composition = compositionFromOverview({
    chainId: BASE,
    assets: [],
    rows: [row({
      valueUsd: 2000, primaryTokenAddress: TOK, secondaryTokenAddress: USDC, primaryTokenAmount: 10, secondaryTokenAmount: 1000,
      primaryTokenValueUsd: 1000, secondaryTokenValueUsd: 1000, metadata: { ...row({}).metadata, isFullRange: true, feeTierLabel: "stable" },
    })],
    live: live("ok"),
  });
  assert.deepEqual(composition.curves, []);
  assert.equal(composition.fixedUsd, 2000);
  assert.ok(composition.unsolvable.includes(TOK));
});

test("an ok live read that missed positions or locks keeps the wallet value partial; a rewards-only failure does not", () => {
  const withReasons = (reasonCodes: string[]): LiveSnapshotResult => {
    const result = live("ok");
    if (result.status === "ok") result.snapshot.reasonCodes = reasonCodes;
    return result;
  };
  const missed = compositionFromOverview({ chainId: BASE, assets: [], rows: [], live: withReasons(["lock_enumeration_failed", "position_read_failed:7"]) });
  assert.deepEqual(missed.reasonCodes, ["capital_live_discovery_incomplete"]);
  const rewardsOnly = compositionFromOverview({ chainId: BASE, assets: [], rows: [], live: withReasons(["pending_rewards_unavailable"]) });
  assert.deepEqual(rewardsOnly.reasonCodes, []);
});

test("an incomplete wallet-token read keeps the wallet value partial", () => {
  const composition = compositionFromOverview({ chainId: BASE, assets: [], rows: [], live: live("ok"), walletTokensIncomplete: true });
  assert.deepEqual(composition.reasonCodes, ["capital_wallet_tokens_incomplete"]);
});

test("unclaimed rewards join the composition; a gauge reward shared by two positions counts once", () => {
  const reward = (kind: "emissions" | "fees", tokenAddress: string, amount: number | null, sharedPositionCount = 1) =>
    ({ kind, scope: sharedPositionCount > 1 ? "gauge" as const : "position" as const, tokenAddress, tokenSymbol: null, amount, sharedPositionCount });
  const composition = compositionFromOverview({
    chainId: BASE,
    assets: [],
    rows: [
      row({ family: "governance_lock", valueUsd: 0, pendingRewards: [reward("emissions", NEW_AERO, 10, 2), reward("fees", USDC, 3)] }),
      row({ family: "governance_lock", valueUsd: 0, pendingRewards: [reward("emissions", NEW_AERO, 10, 2)] }),
    ],
    live: { ...live("ok"), snapshot: { ...(live("ok") as { snapshot: LiveSnapshot }).snapshot, tokenInfo: { [NEW_AERO]: { decimals: 18, price: { usd: 2, lastUpdatedAt: null } }, [USDC]: { decimals: 6, price: { usd: 1, lastUpdatedAt: null } } } } } as LiveSnapshotResult,
  });
  assert.deepEqual(composition.pending, [{ token: NEW_AERO, quantity: 5 }, { token: USDC, quantity: 3 }, { token: NEW_AERO, quantity: 5 }]);
  assert.deepEqual(composition.reasonCodes, []);
});

test("an unread or unpriced pending reward keeps the wallet value partial instead of counting zero", () => {
  const composition = compositionFromOverview({
    chainId: BASE,
    assets: [],
    rows: [row({ family: "governance_lock", valueUsd: 0, pendingRewards: [
      { kind: "fees", scope: "position", tokenAddress: TOK, tokenSymbol: null, amount: null, sharedPositionCount: 1 },
      { kind: "fees", scope: "position", tokenAddress: "0x4444444444444444444444444444444444444444", tokenSymbol: null, amount: 2, sharedPositionCount: 1 },
    ] })],
    live: live("ok"),
  });
  assert.deepEqual(composition.pending, []);
  assert.deepEqual(composition.reasonCodes, ["capital_pending_rewards_unpriced", "capital_pending_rewards_unread"]);
});
