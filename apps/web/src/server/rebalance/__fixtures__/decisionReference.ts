/** Reference case of spec 020 (position 7203233, WETH/USDC on Base) as decision service inputs. */
import { getLiquidityForAmount0 } from "@/rebalance/amounts";
import { priceToTick } from "@/rebalance/tickMath";
import type { DepositDetailView, DepositSummaryView } from "@/server/deposits/deposits.types";
import { getSqrtRatioAtTick } from "@/server/live/clMath";

import type { LiveSnapshotResult } from "@/server/live/snapshot";

import type { DecisionBadgeDeps, DecisionDeps } from "../decision.service";

export const HOUR = 3_600_000;
export const NOW = new Date(Date.UTC(2026, 11, 10, 12, 20));
export const LAST = Date.UTC(2026, 11, 10, 12);
const WETH = "0x4200000000000000000000000000000000000006";
const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
export const WALLET = "0x00000000000000000000000000000000000000a1";
/** The reference position belongs to the legacy Slipstream manager: read-only analysis must not need the new one. */
export const MANAGER = "0x827922686190790b37229fd06084350e74485b72";
export const DEPOSIT_ID = `8453:${MANAGER}:7203233`;

// Reference case of spec 020: WETH/USDC at 1,462.2, range 1,469.4–1,631.3, 23.833 WETH and no USDC.
const tickLower = Math.round(priceToTick(1469.4, 18, 6));
const tickUpper = Math.round(priceToTick(1631.3, 18, 6));
const tick = Math.floor(priceToTick(1462.2, 18, 6));
const sqrtPriceX96 = BigInt(Math.round(Math.sqrt(1462.2 * 1e-12) * 2 ** 96));
const liquidity = getLiquidityForAmount0(getSqrtRatioAtTick(tickLower), getSqrtRatioAtTick(tickUpper), 23_833n * 10n ** 15n);

const livePosition = {
  chainId: 8453,
  protocolVersion: "aerodrome",
  positionManager: MANAGER,
  tokenId: "7203233",
  custody: "gauge",
  gauge: null,
  pool: "0x4a7af46b0000000000000000000000000000366c",
  token0: WETH,
  token1: USDC,
  tickSpacing: 1,
  tickLower,
  tickUpper,
  liquidity: liquidity.toString(),
  currentTick: tick,
  sqrtPriceX96: sqrtPriceX96.toString(),
  feePips: 343,
  amount0: null,
  amount1: null,
  inRange: false,
  closed: false,
  pendingFees: null,
  pendingEmissionsRaw: null,
  reasonCodes: [],
  valuation: { tokenId: "7203233", principalUsd: null, pendingFeesUsd: null, tokens: [], reasonCodes: [] },
};

export const snapshotWith = (positions: Array<Record<string, unknown>>, status: "ok" | "stale" = "ok"): LiveSnapshotResult => {
  const snapshot = {
    chainId: 8453,
    walletAddress: WALLET,
    blockNumber: "100",
    blockTimestamp: null,
    capturedAt: new Date(NOW.getTime() - 30_000).toISOString(),
    positions,
    locks: [],
    tokenInfo: { [WETH]: { decimals: 18, price: null }, [USDC]: { decimals: 6, price: { usd: 1, lastUpdatedAt: null } } },
    coverage: "full",
    reasonCodes: [],
  } as unknown as Extract<LiveSnapshotResult, { status: "ok" }>["snapshot"];
  return status === "ok"
    ? { status: "ok", source: "cache", snapshot, ageSeconds: 30 }
    : { status: "stale", source: "last_good", snapshot, ageSeconds: 900, error: "rpc failed" };
};

export const live = { position: livePosition, snapshot: snapshotWith([livePosition]) };

export const deposit = {
  depositId: DEPOSIT_ID,
  poolId: "pool-weth-usdc",
  status: "open_out_of_range",
  openedAt: new Date(NOW.getTime() - 1.3 * 24 * HOUR).toISOString(),
  closedAt: null,
  currentValueUsd: 34_849,
  capitalEnteredUsd: 36_021,
  capitalWithdrawnUsd: 0,
  realizedPnlUsd: 0,
  unrealizedPnlUsd: -1172,
  totalReturnPct: -3.25,
  coverageReasonCodes: [],
  poolKind: "cl",
  token0Address: WETH,
  token1Address: USDC,
  token0Symbol: "WETH",
  token1Symbol: "USDC",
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

// Hourly closes cycle over three levels (returns −r, −r, +2r) so the 24 h volatility is exactly 81% and the 4-hour
// samples of the 7-day window still move; the latest close is outside the range, the one before it inside.
const r = 0.81 / Math.sqrt(24 * 365) / Math.sqrt(2);
const hourly = Array.from({ length: 17 * 24 + 1 }, (_, index) => {
  const time = LAST - (17 * 24 - index) * HOUR;
  const fromLast = 17 * 24 - index;
  return { time, price: 1462.2 * Math.exp(r * (fromLast % 3)) };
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

export const deps = (overrides: Partial<DecisionDeps> = {}): DecisionDeps => ({
  readLive: async () => live.snapshot,
  readDeposit: async () => deposit,
  readClosedPoolDeposits: async () => [closed, deposit as unknown as DepositSummaryView],
  readPrices: async (input) => priceRows(input.resolution),
  now: () => NOW,
  ...overrides,
});

export const input = { chainId: 8453, walletAddress: WALLET, depositId: DEPOSIT_ID, widenDistancePct: 0.02 };

export const badgeDeps = (overrides: Partial<DecisionBadgeDeps> = {}): DecisionBadgeDeps => ({
  readLive: async () => live.snapshot,
  readOpenDeposits: async () => [deposit as unknown as DepositSummaryView],
  readPrices: async (priceInput) => priceRows(priceInput.resolution),
  now: () => NOW,
  ...overrides,
});
