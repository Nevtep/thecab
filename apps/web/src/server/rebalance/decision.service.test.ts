import assert from "node:assert/strict";
import test from "node:test";

import { getLiquidityForAmount0 } from "@/rebalance/amounts";
import { priceToTick } from "@/rebalance/tickMath";
import type { DepositDetailView, DepositSummaryView } from "@/server/deposits/deposits.types";
import { getSqrtRatioAtTick } from "@/server/live/clMath";

import { readDecision, type DecisionDeps } from "./decision.service";
import type { RebalanceState } from "./state";

const HOUR = 3_600_000;
const NOW = new Date(Date.UTC(2026, 11, 10, 12, 20));
const LAST = Date.UTC(2026, 11, 10, 12);
const WETH = "0x4200000000000000000000000000000000000006";
const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const WALLET = "0x00000000000000000000000000000000000000a1";
const DEPOSIT_ID = "8453:0x827922686190790b37229fd06084350e74485b72:7203233";

// Reference case of spec 020: WETH/USDC at 1,462.2, range 1,469.4–1,631.3, 23.833 WETH and no USDC.
const tickLower = Math.round(priceToTick(1469.4, 18, 6));
const tickUpper = Math.round(priceToTick(1631.3, 18, 6));
const tick = Math.floor(priceToTick(1462.2, 18, 6));
const sqrtPriceX96 = BigInt(Math.round(Math.sqrt(1462.2 * 1e-12) * 2 ** 96));
const liquidity = getLiquidityForAmount0(getSqrtRatioAtTick(tickLower), getSqrtRatioAtTick(tickUpper), 23_833n * 10n ** 15n);

const state: RebalanceState = {
  status: "ok",
  chainId: 8453,
  block: 100n,
  walletAddress: WALLET,
  position: { tokenId: 7203233n, staked: true, liquidity, tickLower, tickUpper, tokensOwed0: 0n, tokensOwed1: 0n, positionApproved: false },
  pool: {
    address: "0x4a7af46b0000000000000000000000000000366c",
    token0: { address: WETH, symbol: "WETH", decimals: 18, walletBalance: 0n, allowanceToRouter: 0n },
    token1: { address: USDC, symbol: "USDC", decimals: 6, walletBalance: 0n, allowanceToRouter: 0n },
    tickSpacing: 1,
    feePips: 343,
    sqrtPriceX96,
    tick,
    liquidity: 10n ** 20n,
  },
  gauge: null,
};

const deposit = {
  depositId: DEPOSIT_ID,
  poolId: "pool-weth-usdc",
  status: "open_out_of_range",
  openedAt: new Date(NOW.getTime() - 1.3 * 24 * HOUR).toISOString(),
  closedAt: null,
  currentValueUsd: 34_849,
  capitalEnteredUsd: 36_021,
  capitalWithdrawnUsd: 0,
  aeroBreakEven: {
    basis: "current",
    ilUsd: -254,
    aeroEarned: { claimed: 0, pending: 1169.65, total: 1169.65, claimedIsLowerBound: false },
    otherIncomeUsd: 0,
    rewardsUsd: 0,
    differenceVsHoldingUsd: -254,
    breakEvenPriceUsd: null,
    currentAeroPriceUsd: 0.327,
    marginPct: null,
    status: "not_covered",
    reasonCodes: [],
  },
} as unknown as DepositDetailView;

// Hourly closes alternate ±r so the 24 h volatility is exactly 81%; the latest close is outside the range.
const r = 0.81 / Math.sqrt(24 * 365);
const hourly = Array.from({ length: 17 * 24 + 1 }, (_, index) => {
  const time = LAST - (17 * 24 - index) * HOUR;
  const fromLast = 17 * 24 - index;
  return { time, price: fromLast % 2 ? 1462.2 * Math.exp(r) : 1462.2 };
});
const priceRows = (resolution: "hourly" | "daily") => (resolution === "daily" ? [] : hourly.flatMap((point) => [
  { tokenAddress: WETH, pricedAt: new Date(point.time), priceUsd: String(point.price) },
  { tokenAddress: USDC, pricedAt: new Date(point.time), priceUsd: "1" },
]));

const closed = {
  depositId: "8453:0x827922686190790b37229fd06084350e74485b72:7199926",
  poolId: "pool-weth-usdc",
  status: "closed",
  openedAt: "2026-11-01T00:00:00.000Z",
  closedAt: "2026-11-03T12:00:00.000Z",
  rangeLowerPrice: 1000,
  rangeUpperPrice: 1100,
  aeroBreakEven: { ilUsd: -100, rewardsUsd: 50, differenceVsHoldingUsd: -50 },
} as unknown as DepositSummaryView;

const deps = (overrides: Partial<DecisionDeps> = {}): DecisionDeps => ({
  readState: async () => state,
  readDeposit: async () => deposit,
  readClosedPoolDeposits: async () => [closed, deposit as unknown as DepositSummaryView],
  readPrices: async (input) => priceRows(input.resolution),
  readTokenUsd: async () => ({ usd: 1, reasonCodes: [] }),
  now: () => NOW,
  ...overrides,
});

const input = { chainId: 8453, walletAddress: WALLET, tokenId: 7203233n, depositId: DEPOSIT_ID, widenDistancePct: 0.02 };
const near = (actual: number | null | undefined, expected: number, tolerance: number) => {
  assert.ok(typeof actual === "number", `value is unavailable (${actual})`);
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} is not within ${tolerance} of ${expected}`);
};

test("the panel shows the exit side, the distance to the nearest edge and when the price left (FR-001)", async () => {
  const view = await readDecision(input, deps());
  assert.equal(view.status, "ok");
  if (view.status !== "ok") return;
  assert.equal(view.position.inRange, false);
  assert.equal(view.position.exitSide, "below");
  near(view.position.distancePct, 0.0049, 0.0002);
  assert.equal(view.position.exitedAt, new Date(LAST).toISOString());
  near(view.position.amounts.amount0, 23.833, 0.001);
  assert.equal(view.position.amounts.amount1, 0);
});

test("where you stand reproduces the reference case: −$789, +$129 and 1,170 AERO worth $383 (FR-002)", async () => {
  const view = await readDecision(input, deps());
  assert.ok(view.status === "ok");
  near(view.whereYouStand.resultVsCapitalUsd.withAero.value, -789, 1);
  near(view.whereYouStand.resultVsCapitalUsd.withoutAero.value, -1172, 1);
  near(view.whereYouStand.differenceVsHoldingUsd.value, 129, 1);
  near(view.whereYouStand.pendingAero.usd, 383, 1);
  assert.deepEqual(view.whereYouStand.capitalBreakEven, { value: null, reasonCodes: ["break_even_price_not_implemented"] });
  near(view.rewardRate.perDayUsd, 294, 1);
});

test("the market and model use the stored 24 h volatility and badge the position near the range (FR-003, FR-012)", async () => {
  const view = await readDecision(input, deps());
  assert.ok(view.status === "ok");
  assert.equal(view.market.volatility.day.status, "ok");
  near(view.decision.sigma.day, 0.81, 1e-6);
  assert.equal(view.badge.kind, "near_range");
  near(view.badge.kind === "near_range" ? view.badge.touch24h : null, 0.908, 0.002);
});

test("the history compares the user's other closed positions in the pool and marks fewer than 10 as a hint (FR-009)", async () => {
  const view = await readDecision(input, deps());
  assert.ok(view.status === "ok");
  assert.equal(view.history.closedCount, 1);
  assert.equal(view.history.isHint, true);
  const [row] = view.history.rows;
  near(row.widthPct, 0.1, 1e-12);
  near(row.durationDays, 2.5, 1e-12);
  near(row.coverageAchieved, 0.5, 1e-12);
  assert.equal(row.netLpResultUsd, -50);
  assert.equal(row.volatilityAtEntry, null);
  assert.ok(row.reasonCodes.includes("price_history_incomplete"));
});

test("missing price, volatility and reward rate leave the numbers unavailable with reasons (FR-010)", async () => {
  const view = await readDecision(input, deps({
    readPrices: async () => [],
    readTokenUsd: async () => ({ usd: null, reasonCodes: ["quote_price_unavailable"] }),
    readDeposit: async () => ({ ...deposit, aeroBreakEven: { ...deposit.aeroBreakEven!, aeroEarned: { claimed: null, pending: null, total: null, claimedIsLowerBound: false }, reasonCodes: ["earned_shared_across_gauge_positions"] } }),
  }));
  assert.ok(view.status === "ok");
  assert.equal(view.rewardRate.perDayUsd, null);
  assert.deepEqual(view.rewardRate.reasonCodes, ["earned_shared_across_gauge_positions"]);
  assert.equal(view.position.valueUsd, null);
  assert.equal(view.decision.sigmaStar, null);
  assert.deepEqual(view.badge, { kind: "unavailable", reasonCodes: ["volatility_unavailable"] });
  assert.equal(view.position.exitedAt, null);
});

test("a deposit of another position or chain is refused, and live read errors pass through", async () => {
  assert.deepEqual(await readDecision({ ...input, tokenId: 1n }, deps()), { status: "error", code: "DEPOSIT_MISMATCH" });
  assert.deepEqual(await readDecision(input, deps({ readState: async () => ({ status: "error", code: "NOT_OWNER" }) })), { status: "error", code: "NOT_OWNER" });
});
