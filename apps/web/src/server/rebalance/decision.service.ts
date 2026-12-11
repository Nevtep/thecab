/**
 * Out-of-range decision panel of one open concentrated deposit (spec 020): live position state (spec 017 FR-006),
 * the deposit's spec 018 numbers, stored hourly and daily prices (FR-003, workers store them), the driftless model
 * and its options (FR-004 to FR-007, FR-012) and the user's own closed positions in the same pool (FR-009).
 * Read only: no accounting is written and no historical price is fetched here.
 */
import { buildMarket, exitTime, pairSeries, type Market } from "@/rebalance/decision/market";
import { realizedVolatility } from "@/rebalance/decision/model";
import {
  buildDecisionOptions,
  decisionSummary,
  statusBadge,
  type DecisionResult,
  type DecisionSummary,
  type StatusBadge,
} from "@/rebalance/decision/options";
import { tickToPrice } from "@/rebalance/tickMath";
import type { DepositDetailView, DepositSummaryView } from "@/server/deposits/deposits.types";
import { getAmountsForLiquidity, isInRange } from "@/server/live/clMath";
import { toDecimalNumber } from "@/server/live/valuation";

import type { RebalanceState, RebalanceStateError } from "./state";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const HOURLY_DAYS = 17;
const DAILY_DAYS = 130;
/** FR-009: below this many closed positions the comparison is a hint, not a rule. */
export const HISTORY_RULE_MINIMUM = 10;

export const DECISION_SERVICE_REASONS = {
  openedAt: "opened_at_unavailable",
  aeroQuantity: "aero_quantity_unavailable",
  aeroPrice: "aero_price_unavailable",
  entryPrice: "entry_price_unavailable",
  breakEvenNotImplemented: "break_even_price_not_implemented",
  ilUnavailable: "il_unavailable",
  noLoss: "no_loss_to_cover",
} as const;

type PriceRow = { tokenAddress: string; pricedAt: Date; priceUsd: string };
type Quote = { usd: number | null; reasonCodes: string[] };

export type DecisionDeps = {
  readState: (input: { chainId: number; walletAddress: string; tokenId: bigint }) => Promise<RebalanceState | RebalanceStateError>;
  readDeposit: (input: { chainId: number; walletAddress: string; depositId: string }) => Promise<DepositDetailView>;
  readClosedPoolDeposits: (input: { chainId: number; walletAddress: string; poolId: string }) => Promise<DepositSummaryView[]>;
  readPrices: (input: { chainId: number; tokenAddresses: string[]; startAt: Date; endAt: Date; resolution: "hourly" | "daily" }) => Promise<PriceRow[]>;
  readTokenUsd: (input: { chainId: number; walletAddress: string; tokenAddress: string }) => Promise<Quote>;
  now: () => Date;
};

type Measured = { value: number | null; reasonCodes: string[] };

export type DecisionHistoryRow = {
  depositId: string;
  widthPct: number | null;
  durationDays: number | null;
  volatilityAtEntry: number | null;
  coverageAchieved: number | null;
  netLpResultUsd: number | null;
  reasonCodes: string[];
};

export type DecisionView = {
  status: "ok";
  identity: { chainId: number; depositId: string; tokenId: string; poolAddress: string };
  asOf: { block: string; at: string };
  tokens: { token0: { address: string; symbol: string }; token1: { address: string; symbol: string } };
  position: {
    inRange: boolean;
    exitSide: "below" | "above" | null;
    distancePct: number | null;
    exitedAt: string | null;
    exitReasonCode: string | null;
    price: number;
    range: { lower: number; upper: number; tickLower: number; tickUpper: number };
    amounts: { amount0: number; amount1: number };
    valueUsd: number | null;
    entryPrice: Measured;
  };
  whereYouStand: {
    resultVsCapitalUsd: { withAero: Measured; withoutAero: Measured };
    differenceVsHoldingUsd: Measured;
    ilUsd: number | null;
    capitalBreakEven: Measured;
    assetBreakEven: Measured;
    pendingAero: { amount: number | null; usd: number | null; reasonCodes: string[] };
  };
  rewardRate: { perDayUsd: number | null; daysOpen: number | null; earnedUsd: number | null; reasonCodes: string[] };
  market: Market;
  decision: DecisionResult;
  summary: DecisionSummary | null;
  badge: StatusBadge;
  widenDistancePct: number;
  history: { rows: DecisionHistoryRow[]; closedCount: number; isHint: boolean };
};

export type DecisionError = RebalanceStateError | { status: "error"; code: "DEPOSIT_MISMATCH" };

const sumKnown = (values: Array<number | null>) => (values.some((value) => value === null) ? null : values.reduce<number>((sum, value) => sum + value!, 0));

function rewardRate(deposit: DepositDetailView, now: Date): DecisionView["rewardRate"] {
  const block = deposit.aeroBreakEven;
  const earned = block?.aeroEarned.total ?? null;
  const price = block?.currentAeroPriceUsd ?? null;
  const openedAt = deposit.openedAt ? Date.parse(deposit.openedAt) : Number.NaN;
  const daysOpen = Number.isFinite(openedAt) && now.getTime() > openedAt ? (now.getTime() - openedAt) / DAY_MS : null;
  const reasonCodes = [
    ...(earned === null ? (block?.reasonCodes.length ? block.reasonCodes : [DECISION_SERVICE_REASONS.aeroQuantity]) : []),
    ...(price === null ? [DECISION_SERVICE_REASONS.aeroPrice] : []),
    ...(daysOpen === null ? [DECISION_SERVICE_REASONS.openedAt] : []),
  ];
  const earnedUsd = earned !== null && price !== null ? earned * price : null;
  // Spec 020 reference case: the measured rate is the AERO earned, at the current price, per day open.
  return { perDayUsd: earnedUsd !== null && daysOpen !== null ? earnedUsd / daysOpen : null, daysOpen, earnedUsd, reasonCodes: [...new Set(reasonCodes)] };
}

function whereYouStand(deposit: DepositDetailView): DecisionView["whereYouStand"] {
  const block = deposit.aeroBreakEven;
  const price = block?.currentAeroPriceUsd ?? null;
  const pending = block?.aeroEarned.pending ?? null;
  const pendingUsd = pending !== null && price !== null ? pending * price : null;
  const earned = block?.aeroEarned.total ?? null;
  const aeroUsd = earned !== null && price !== null ? earned * price : null;
  const other = block?.otherIncomeUsd ?? null;
  const blockCodes = block?.reasonCodes ?? [DECISION_SERVICE_REASONS.aeroQuantity];
  const capitalResult = deposit.currentValueUsd + deposit.capitalWithdrawnUsd - deposit.capitalEnteredUsd;
  const withoutAero = other === null ? null : capitalResult + other;
  const il = block?.ilUsd ?? null;
  const claimedRewards = block?.rewardsUsd ?? null;
  const notImplemented = { value: null, reasonCodes: [DECISION_SERVICE_REASONS.breakEvenNotImplemented] };
  return {
    resultVsCapitalUsd: {
      withoutAero: { value: withoutAero, reasonCodes: withoutAero === null ? blockCodes : [] },
      withAero: {
        value: withoutAero !== null && aeroUsd !== null ? withoutAero + aeroUsd : null,
        reasonCodes: withoutAero !== null && aeroUsd !== null ? [] : blockCodes,
      },
    },
    // Rewards (claimed, spec 018) plus pending AERO at the current price, plus the impermanent loss.
    differenceVsHoldingUsd: (() => {
      const value = il === null ? null : sumKnown([il, claimedRewards, pending === 0 ? 0 : pendingUsd]);
      return { value, reasonCodes: value === null ? (il === null ? [DECISION_SERVICE_REASONS.ilUnavailable, ...blockCodes] : blockCodes) : [] };
    })(),
    ilUsd: il,
    // Spec 018 FR-014 and FR-015 need chain-scoped stablecoin legs, which do not exist yet (spec 018 open decision 6).
    capitalBreakEven: notImplemented,
    assetBreakEven: notImplemented,
    pendingAero: { amount: pending, usd: pendingUsd, reasonCodes: pending === null ? blockCodes : [] },
  };
}

function history(rows: DepositSummaryView[], hourly: ReturnType<typeof pairSeries>): DecisionView["history"] {
  const closed = rows.filter((row) => row.status === "closed");
  return {
    closedCount: closed.length,
    isHint: closed.length < HISTORY_RULE_MINIMUM,
    rows: closed.map((row) => {
      const opened = row.openedAt ? Date.parse(row.openedAt) : Number.NaN;
      const closedAt = row.closedAt ? Date.parse(row.closedAt) : Number.NaN;
      const il = row.aeroBreakEven?.ilUsd ?? null;
      const rewards = row.aeroBreakEven?.rewardsUsd ?? null;
      const volatility = Number.isFinite(opened)
        ? realizedVolatility({ points: hourly, sampleHours: 1, windowHours: 24, endTime: Math.floor(opened / HOUR_MS) * HOUR_MS })
        : null;
      const reasonCodes = [
        ...(volatility?.status === "ok" ? [] : ["price_history_incomplete"]),
        ...(il === null ? [DECISION_SERVICE_REASONS.ilUnavailable] : il >= 0 ? [DECISION_SERVICE_REASONS.noLoss] : []),
      ];
      return {
        depositId: row.depositId,
        widthPct: row.rangeLowerPrice && row.rangeUpperPrice ? row.rangeUpperPrice / row.rangeLowerPrice - 1 : null,
        durationDays: Number.isFinite(opened) && Number.isFinite(closedAt) ? (closedAt - opened) / DAY_MS : null,
        volatilityAtEntry: volatility?.status === "ok" ? volatility.sigmaAnnual : null,
        coverageAchieved: il !== null && il < 0 && rewards !== null ? rewards / -il : null,
        netLpResultUsd: row.aeroBreakEven?.differenceVsHoldingUsd ?? null,
        reasonCodes,
      };
    }),
  };
}

const priceAt = (state: RebalanceState) => {
  const ratio = Number(state.pool.sqrtPriceX96) / 2 ** 96;
  return ratio * ratio * 10 ** (state.pool.token0.decimals - state.pool.token1.decimals);
};

export async function readDecision(
  input: { chainId: number; walletAddress: string; tokenId: bigint; depositId: string; widenDistancePct: number },
  deps: DecisionDeps,
): Promise<DecisionView | DecisionError> {
  const state = await deps.readState(input);
  if (state.status !== "ok") return state;
  const deposit = await deps.readDeposit(input);
  if (!deposit.depositId.endsWith(`:${input.tokenId.toString()}`) || deposit.depositId.split(":")[0] !== String(input.chainId)) {
    return { status: "error", code: "DEPOSIT_MISMATCH" };
  }
  const now = deps.now();
  const { pool, position } = state;
  const tokens = [pool.token0.address, pool.token1.address];
  const [hourlyRows, dailyRows, quote, closedRows] = await Promise.all([
    deps.readPrices({ chainId: input.chainId, tokenAddresses: tokens, startAt: new Date(now.getTime() - HOURLY_DAYS * DAY_MS - HOUR_MS), endAt: now, resolution: "hourly" }),
    deps.readPrices({ chainId: input.chainId, tokenAddresses: tokens, startAt: new Date(now.getTime() - DAILY_DAYS * DAY_MS), endAt: now, resolution: "daily" }),
    deps.readTokenUsd({ chainId: input.chainId, walletAddress: input.walletAddress, tokenAddress: pool.token1.address }),
    deps.readClosedPoolDeposits({ chainId: input.chainId, walletAddress: input.walletAddress, poolId: deposit.poolId }),
  ]);
  const of = (rows: PriceRow[], address: string) => rows.filter((row) => row.tokenAddress.toLowerCase() === address);
  const market = buildMarket({
    hourly: { token0: of(hourlyRows, pool.token0.address), token1: of(hourlyRows, pool.token1.address) },
    daily: { token0: of(dailyRows, pool.token0.address), token1: of(dailyRows, pool.token1.address) },
    now,
  });
  const hourly = pairSeries(of(hourlyRows, pool.token0.address), of(hourlyRows, pool.token1.address));

  const decimals = { token0: pool.token0.decimals, token1: pool.token1.decimals };
  const price = priceAt(state);
  const range = {
    lower: tickToPrice(position.tickLower, decimals.token0, decimals.token1),
    upper: tickToPrice(position.tickUpper, decimals.token0, decimals.token1),
    tickLower: position.tickLower,
    tickUpper: position.tickUpper,
  };
  const raw = getAmountsForLiquidity({ sqrtRatioX96: pool.sqrtPriceX96, tickLower: position.tickLower, tickUpper: position.tickUpper, liquidity: position.liquidity });
  const amounts = { amount0: toDecimalNumber(raw.amount0, decimals.token0), amount1: toDecimalNumber(raw.amount1, decimals.token1) };
  const inRange = isInRange(pool.tick, position.tickLower, position.tickUpper);
  const rate = rewardRate(deposit, now);
  const sigma = {
    day: market.volatility.day.status === "ok" ? market.volatility.day.sigmaAnnual : null,
    week: market.volatility.week.status === "ok" ? market.volatility.week.sigmaAnnual : null,
  };
  const widenDistancePct = input.widenDistancePct;
  const decision = buildDecisionOptions({
    price,
    range,
    amounts,
    decimals,
    tickSpacing: pool.tickSpacing,
    feePips: pool.feePips,
    quoteUsd: quote.usd,
    rewardRatePerDayUsd: rate.perDayUsd,
    sigma,
    bands: market.bands,
    widenDistancePct,
  });
  const wait = decision.options.find((option) => option.kind === "wait");
  const exit = inRange ? { exitedAt: null, reasonCode: null } : exitTime(hourly, range);
  const openedAt = deposit.openedAt ? Date.parse(deposit.openedAt) : Number.NaN;
  const entry = Number.isFinite(openedAt) ? hourly.find((point) => Math.abs(point.time - openedAt) <= HOUR_MS / 2) : undefined;

  return {
    status: "ok",
    identity: { chainId: input.chainId, depositId: deposit.depositId, tokenId: input.tokenId.toString(), poolAddress: pool.address },
    asOf: { block: state.block.toString(), at: now.toISOString() },
    tokens: { token0: { address: pool.token0.address, symbol: pool.token0.symbol }, token1: { address: pool.token1.address, symbol: pool.token1.symbol } },
    position: {
      inRange,
      exitSide: wait?.kind === "wait" ? wait.exitSide : null,
      distancePct: wait?.kind === "wait" ? wait.distancePct : null,
      exitedAt: exit.exitedAt === null ? null : new Date(exit.exitedAt).toISOString(),
      exitReasonCode: exit.reasonCode,
      price,
      range,
      amounts,
      valueUsd: quote.usd === null ? null : (amounts.amount0 * price + amounts.amount1) * quote.usd,
      entryPrice: entry ? { value: entry.price, reasonCodes: [] } : { value: null, reasonCodes: [DECISION_SERVICE_REASONS.entryPrice] },
    },
    whereYouStand: whereYouStand(deposit),
    rewardRate: rate,
    market,
    decision,
    summary: decisionSummary(decision),
    badge: statusBadge({ ...decision, inRange }),
    widenDistancePct,
    history: history(closedRows.filter((row) => row.depositId !== deposit.depositId), hourly),
  };
}
