/** Reference case of spec 020 (position 7203233, WETH/USDC on Base) as decision service inputs. */
import { getLiquidityForAmount0 } from "@/rebalance/amounts";
import { priceToTick } from "@/rebalance/tickMath";
import type { DepositDetailView, DepositSummaryView } from "@/server/deposits/deposits.types";
import { getSqrtRatioAtTick } from "@/server/live/clMath";

import type { DecisionDeps } from "../decision.service";
import type { RebalanceState } from "../state";

export const HOUR = 3_600_000;
export const NOW = new Date(Date.UTC(2026, 11, 10, 12, 20));
export const LAST = Date.UTC(2026, 11, 10, 12);
const WETH = "0x4200000000000000000000000000000000000006";
const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
export const WALLET = "0x00000000000000000000000000000000000000a1";
export const DEPOSIT_ID = "8453:0x827922686190790b37229fd06084350e74485b72:7203233";

// Reference case of spec 020: WETH/USDC at 1,462.2, range 1,469.4–1,631.3, 23.833 WETH and no USDC.
const tickLower = Math.round(priceToTick(1469.4, 18, 6));
const tickUpper = Math.round(priceToTick(1631.3, 18, 6));
const tick = Math.floor(priceToTick(1462.2, 18, 6));
const sqrtPriceX96 = BigInt(Math.round(Math.sqrt(1462.2 * 1e-12) * 2 ** 96));
const liquidity = getLiquidityForAmount0(getSqrtRatioAtTick(tickLower), getSqrtRatioAtTick(tickUpper), 23_833n * 10n ** 15n);

export const state: RebalanceState = {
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

export const deposit = {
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

export const deps = (overrides: Partial<DecisionDeps> = {}): DecisionDeps => ({
  readState: async () => state,
  readDeposit: async () => deposit,
  readClosedPoolDeposits: async () => [closed, deposit as unknown as DepositSummaryView],
  readPrices: async (input) => priceRows(input.resolution),
  readTokenUsd: async () => ({ usd: 1, reasonCodes: [] }),
  now: () => NOW,
  ...overrides,
});

export const input = { chainId: 8453, walletAddress: WALLET, tokenId: 7203233n, depositId: DEPOSIT_ID, widenDistancePct: 0.02 };
