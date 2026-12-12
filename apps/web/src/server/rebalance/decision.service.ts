/**
 * Out-of-range decision panel of one open concentrated deposit (spec 020): live position state from the shared
 * cached reader (spec 017 FR-006, with its last-good fallback and age),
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
  type ReRangeKind,
  type DecisionResult,
  type DecisionSummary,
  type StatusBadge,
} from "@/rebalance/decision/options";
import { tickToPrice } from "@/rebalance/tickMath";
import { knownValueChangeUsd } from "@/server/deposits/depositReturn";
import { breakEvenPriceFigure, computeNewRangeCapitalBreakEven, POSITION_BREAK_EVEN_REASONS, type CapitalBreakEvenView, type PositionCurve } from "@/server/deposits/positionBreakEven";
import type { DepositDetailView, DepositSummaryView } from "@/server/deposits/deposits.types";
import { getAmountsForLiquidity, isInRange } from "@/server/live/clMath";
import type { LiveSnapshotResult } from "@/server/live/snapshot";
import { toDecimalNumber } from "@/server/live/valuation";

import { livePositionFor, liveTokenUsd, parseDepositIdentity, type LiveDecisionPosition, type LivePositionError } from "./decision.live";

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
  capitalResult: "capital_result_unavailable",
} as const;

type PriceRow = { tokenAddress: string; pricedAt: Date; priceUsd: string };
type Quote = { usd: number | null; reasonCodes: string[] };
type ReadPrices = (input: { chainId: number; tokenAddresses: string[]; startAt: Date; endAt: Date; resolution: "hourly" | "daily" }) => Promise<PriceRow[]>;
type ReadLive = (input: { chainId: number; walletAddress: string }) => Promise<LiveSnapshotResult>;

export type DecisionDeps = {
  readLive: ReadLive;
  readDeposit: (input: { chainId: number; walletAddress: string; depositId: string }) => Promise<DepositDetailView>;
  readClosedPoolDeposits: (input: { chainId: number; walletAddress: string; poolId: string }) => Promise<DepositSummaryView[]>;
  readPrices: ReadPrices;
  now: () => Date;
};

export type DecisionBadgeDeps = {
  readLive: ReadLive;
  /** The wallet's open deposits on the chain, from the deposits read model. */
  readOpenDeposits: (input: { chainId: number; walletAddress: string }) => Promise<DepositSummaryView[]>;
  readPrices: ReadPrices;
  now: () => Date;
};

export type LiveAge = LiveDecisionPosition["live"];

type Measured = { value: number | null; reasonCodes: string[] };
/** A break-even price as the deposit screen states it (spec 018 FR-014, FR-015): the price or its reason, the status and the percentage. */
export type CapitalBreakEvenFigure = Measured & { status: string | null; movePct: number | null };
export type AssetBreakEvenFigure = Measured & { status: string | null; marginPct: number | null };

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
  identity: { chainId: number; depositId: string; positionManager: string; tokenId: string; poolAddress: string };
  asOf: { block: string; at: string };
  /** Where the live position state comes from and how old it is (a last-good copy when the RPC failed). */
  live: LiveAge;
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
    /** `movePct`: the move from the current price to the break-even (`p / current − 1`). */
    capitalBreakEven: CapitalBreakEvenFigure;
    /** `marginPct`: how far the current price is from the break-even (`current / p* − 1`; positive when above it). */
    assetBreakEven: AssetBreakEvenFigure;
    /** The volatile asset the break-even prices above (symbol null when the deposit block does not name it). */
    breakEvenAsset: { address: string | null; symbol: string | null };
    pendingAero: { amount: number | null; usd: number | null; reasonCodes: string[] };
  };
  rewardRate: { perDayUsd: number | null; daysOpen: number | null; earnedUsd: number | null; reasonCodes: string[] };
  market: Market;
  decision: DecisionResult;
  /** Capital break-even (spec 018 FR-015) of each re-range option's new range (FR-006). */
  newCapitalBreakEven: Partial<Record<ReRangeKind, CapitalBreakEvenFigure>>;
  summary: DecisionSummary | null;
  badge: StatusBadge;
  widenDistancePct: number;
  history: { rows: DecisionHistoryRow[]; closedCount: number; isHint: boolean };
};

export type DecisionError = LivePositionError | { status: "error"; code: "DEPOSIT_MISMATCH" };

export type DecisionBadgeRow = { depositId: string; badge: StatusBadge; live: LiveAge } | { depositId: string; badge: null; code: LivePositionError["code"] };

const sumKnown = (values: Array<number | null>) => (values.some((value) => value === null) ? null : values.reduce<number>((sum, value) => sum + value!, 0));

function rewardRate(deposit: DepositSummaryView, now: Date): DecisionView["rewardRate"] {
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

function breakEvenAsset(deposit: DepositDetailView): { address: string | null; symbol: string | null } {
  const block = deposit.capitalBreakEven ?? deposit.assetBreakEven;
  const address = block?.volatileAddress?.toLowerCase() ?? null;
  if (!address) return { address: null, symbol: null };
  const symbol = block?.volatileSymbol
    ?? (deposit.token0Address?.toLowerCase() === address ? deposit.token0Symbol : deposit.token1Address?.toLowerCase() === address ? deposit.token1Symbol : null)
    ?? null;
  return { address, symbol };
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
  // Spec 018: the deposit's value change only when its capital is evidenced; otherwise its coverage reasons.
  const capitalResult = knownValueChangeUsd(deposit);
  const capitalCodes = capitalResult !== null
    ? []
    : deposit.coverageReasonCodes.length > 0 ? deposit.coverageReasonCodes : [DECISION_SERVICE_REASONS.capitalResult];
  const withoutAero = other === null || capitalResult === null ? null : capitalResult + other;
  const withoutAeroCodes = [...new Set([...capitalCodes, ...(other === null ? blockCodes : [])])];
  const il = block?.ilUsd ?? null;
  const claimedRewards = block?.rewardsUsd ?? null;
  return {
    resultVsCapitalUsd: {
      withoutAero: { value: withoutAero, reasonCodes: withoutAeroCodes },
      withAero: {
        value: withoutAero !== null && aeroUsd !== null ? withoutAero + aeroUsd : null,
        reasonCodes: [...new Set([...withoutAeroCodes, ...(aeroUsd === null ? blockCodes : [])])],
      },
    },
    // Rewards (claimed, spec 018) plus pending AERO at the current price, plus the impermanent loss.
    differenceVsHoldingUsd: (() => {
      const value = il === null ? null : sumKnown([il, claimedRewards, pending === 0 ? 0 : pendingUsd]);
      return { value, reasonCodes: value === null ? (il === null ? [DECISION_SERVICE_REASONS.ilUnavailable, ...blockCodes] : blockCodes) : [] };
    })(),
    ilUsd: il,
    // The figures the deposit screen shows (spec 018 FR-014, FR-015), read from the same deposit.
    capitalBreakEven: { ...breakEvenPriceFigure(deposit.capitalBreakEven), status: deposit.capitalBreakEven?.status ?? null, movePct: deposit.capitalBreakEven?.moveNeededPct ?? null },
    assetBreakEven: { ...breakEvenPriceFigure(deposit.assetBreakEven), status: deposit.assetBreakEven?.status ?? null, marginPct: deposit.assetBreakEven?.marginPct ?? null },
    breakEvenAsset: breakEvenAsset(deposit),
    pendingAero: { amount: pending, usd: pendingUsd, reasonCodes: pending === null ? blockCodes : [] },
  };
}

/**
 * FR-006: each re-range option's own capital break-even. The capital and the rewards are the deposit's (spec 018
 * FR-015, reason codes included); the value curve is the new position's: its range ticks and the liquidity its
 * post-swap amounts give. Nothing is estimated when the stable price or the pair is not known.
 */
function newCapitalBreakEvens(input: {
  deposit: DepositDetailView;
  position: LiveDecisionPosition;
  snapshot: LiveSnapshotResult;
  decision: DecisionResult;
}): DecisionView["newCapitalBreakEven"] {
  const { deposit, position } = input;
  const current: CapitalBreakEvenView | undefined = deposit.capitalBreakEven;
  const volatile = current?.volatileAddress?.toLowerCase() ?? null;
  const pair = [position.token0.address, position.token1.address];
  const stable = volatile && pair.includes(volatile) ? pair.find((address) => address !== volatile) ?? null : null;
  const stablePriceUsd = stable ? liveTokenUsd(input.snapshot, stable).usd : null;
  const scale = 10 ** ((position.token0.decimals + position.token1.decimals) / 2);
  const result: DecisionView["newCapitalBreakEven"] = {};
  for (const option of input.decision.options) {
    if (option.kind === "wait" || option.kind === "exit") continue;
    const rawLiquidity = option.liquidity !== null && option.liquidity > 0 ? BigInt(Math.floor(option.liquidity * scale)) : null;
    const curve: PositionCurve | null = volatile && stable && stablePriceUsd !== null && rawLiquidity !== null
      ? {
        liquidity: rawLiquidity, tickLower: option.range.tickLower, tickUpper: option.range.tickUpper,
        decimals0: position.token0.decimals, decimals1: position.token1.decimals,
        volatileIsToken0: position.token0.address === volatile, stablePriceUsd,
      }
      : null;
    const view = computeNewRangeCapitalBreakEven({
      current, curve, currentPriceUsd: current?.currentPriceUsd ?? null,
      curveReasonCode: stable && stablePriceUsd === null ? POSITION_BREAK_EVEN_REASONS.assetPriceUnavailable : undefined,
    });
    result[option.kind] = { ...breakEvenPriceFigure(view), status: view.status, movePct: view.moveNeededPct };
  }
  return result;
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

const priceOf = (position: LiveDecisionPosition) => {
  const ratio = Number(position.sqrtPriceX96) / 2 ** 96;
  return ratio * ratio * 10 ** (position.token0.decimals - position.token1.decimals);
};

const HOURLY_START = (now: Date) => new Date(now.getTime() - HOURLY_DAYS * DAY_MS - HOUR_MS);
const of = (rows: PriceRow[], address: string) => rows.filter((row) => row.tokenAddress.toLowerCase() === address);

/** The model, its options and the FR-012 badge of one deposit; shared by the panel and the badge batch. */
function evaluate(input: {
  deposit: DepositSummaryView;
  position: LiveDecisionPosition;
  hourlyRows: PriceRow[];
  dailyRows: PriceRow[];
  quote: Quote;
  now: Date;
  widenDistancePct: number;
}) {
  const { position, now } = input;
  const market = buildMarket({
    hourly: { token0: of(input.hourlyRows, position.token0.address), token1: of(input.hourlyRows, position.token1.address) },
    daily: { token0: of(input.dailyRows, position.token0.address), token1: of(input.dailyRows, position.token1.address) },
    now,
  });
  const hourly = pairSeries(of(input.hourlyRows, position.token0.address), of(input.hourlyRows, position.token1.address));
  const decimals = { token0: position.token0.decimals, token1: position.token1.decimals };
  const price = priceOf(position);
  const range = {
    lower: tickToPrice(position.tickLower, decimals.token0, decimals.token1),
    upper: tickToPrice(position.tickUpper, decimals.token0, decimals.token1),
    tickLower: position.tickLower,
    tickUpper: position.tickUpper,
  };
  const raw = getAmountsForLiquidity({ sqrtRatioX96: position.sqrtPriceX96, tickLower: position.tickLower, tickUpper: position.tickUpper, liquidity: position.liquidity });
  const amounts = { amount0: toDecimalNumber(raw.amount0, decimals.token0), amount1: toDecimalNumber(raw.amount1, decimals.token1) };
  const inRange = isInRange(position.tick, position.tickLower, position.tickUpper);
  const rate = rewardRate(input.deposit, now);
  const sigma = {
    day: market.volatility.day.status === "ok" ? market.volatility.day.sigmaAnnual : null,
    week: market.volatility.week.status === "ok" ? market.volatility.week.sigmaAnnual : null,
  };
  const decision = buildDecisionOptions({
    price,
    range,
    amounts,
    decimals,
    tickSpacing: position.tickSpacing,
    feePips: position.feePips,
    quoteUsd: input.quote.usd,
    rewardRatePerDayUsd: rate.perDayUsd,
    sigma,
    bands: market.bands,
    widenDistancePct: input.widenDistancePct,
  });
  return { market, hourly, price, range, amounts, inRange, rate, decision, badge: statusBadge({ ...decision, inRange }) };
}

const shortAddress = (address: string) => `${address.slice(0, 6)}…${address.slice(-4)}`;
function symbolOf(deposit: DepositDetailView, address: string) {
  if (deposit.token0Address?.toLowerCase() === address && deposit.token0Symbol) return deposit.token0Symbol;
  if (deposit.token1Address?.toLowerCase() === address && deposit.token1Symbol) return deposit.token1Symbol;
  return shortAddress(address);
}

export async function readDecision(
  input: { chainId: number; walletAddress: string; depositId: string; widenDistancePct: number },
  deps: DecisionDeps,
): Promise<DecisionView | DecisionError> {
  const identity = parseDepositIdentity(input.depositId);
  if (!identity || identity.chainId !== input.chainId) return { status: "error", code: "DEPOSIT_MISMATCH" };
  const [snapshot, deposit] = await Promise.all([
    deps.readLive({ chainId: input.chainId, walletAddress: input.walletAddress }),
    deps.readDeposit(input),
  ]);
  if (deposit.depositId.toLowerCase() !== input.depositId.toLowerCase()) return { status: "error", code: "DEPOSIT_MISMATCH" };
  const position = livePositionFor(snapshot, identity);
  if ("status" in position) return position;
  const now = deps.now();
  const tokens = [position.token0.address, position.token1.address];
  const [hourlyRows, dailyRows, closedRows] = await Promise.all([
    deps.readPrices({ chainId: input.chainId, tokenAddresses: tokens, startAt: HOURLY_START(now), endAt: now, resolution: "hourly" }),
    deps.readPrices({ chainId: input.chainId, tokenAddresses: tokens, startAt: new Date(now.getTime() - DAILY_DAYS * DAY_MS), endAt: now, resolution: "daily" }),
    deps.readClosedPoolDeposits({ chainId: input.chainId, walletAddress: input.walletAddress, poolId: deposit.poolId }),
  ]);
  const quote = liveTokenUsd(snapshot, position.token1.address);
  const result = evaluate({ deposit, position, hourlyRows, dailyRows, quote, now, widenDistancePct: input.widenDistancePct });
  const { hourly, decision, inRange, range, amounts, price } = result;
  const wait = decision.options.find((option) => option.kind === "wait");
  const openedAt = deposit.openedAt ? Date.parse(deposit.openedAt) : Number.NaN;
  const opened = Number.isFinite(openedAt) ? openedAt : null;
  const exit = inRange ? { exitedAt: null, reasonCode: null } : exitTime(hourly, range, opened);
  const entry = opened !== null ? hourly.find((point) => Math.abs(point.time - opened) <= HOUR_MS / 2) : undefined;

  return {
    status: "ok",
    identity: { chainId: input.chainId, depositId: deposit.depositId, positionManager: position.positionManager, tokenId: position.tokenId, poolAddress: position.poolAddress },
    asOf: { block: position.live.blockNumber, at: now.toISOString() },
    live: position.live,
    tokens: {
      token0: { address: position.token0.address, symbol: symbolOf(deposit, position.token0.address) },
      token1: { address: position.token1.address, symbol: symbolOf(deposit, position.token1.address) },
    },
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
    rewardRate: result.rate,
    market: result.market,
    decision,
    newCapitalBreakEven: newCapitalBreakEvens({ deposit, position, snapshot, decision }),
    summary: decisionSummary(decision),
    badge: result.badge,
    widenDistancePct: input.widenDistancePct,
    history: history(closedRows.filter((row) => row.depositId !== deposit.depositId), hourly),
  };
}

/**
 * FR-012 badges of every open concentrated deposit of a wallet in one read: one live snapshot, one deposits read
 * and one hourly price read, without charts, daily prices or closed-position history.
 */
export async function readDecisionBadges(
  input: { chainId: number; walletAddress: string; widenDistancePct: number },
  deps: DecisionBadgeDeps,
): Promise<DecisionBadgeRow[]> {
  const [snapshot, deposits] = await Promise.all([deps.readLive(input), deps.readOpenDeposits(input)]);
  const now = deps.now();
  const candidates = deposits.flatMap((deposit) => {
    const identity = deposit.poolKind === "cl" ? parseDepositIdentity(deposit.depositId) : null;
    return identity && identity.chainId === input.chainId ? [{ deposit, position: livePositionFor(snapshot, identity) }] : [];
  });
  const tokens = [...new Set(candidates.flatMap(({ position }) => ("status" in position ? [] : [position.token0.address, position.token1.address])))];
  const hourlyRows = tokens.length === 0
    ? []
    : await deps.readPrices({ chainId: input.chainId, tokenAddresses: tokens, startAt: HOURLY_START(now), endAt: now, resolution: "hourly" });
  return candidates.map(({ deposit, position }) => {
    if ("status" in position) return { depositId: deposit.depositId, badge: null, code: position.code };
    const quote = liveTokenUsd(snapshot, position.token1.address);
    const { badge } = evaluate({ deposit, position, hourlyRows, dailyRows: [], quote, now, widenDistancePct: input.widenDistancePct });
    return { depositId: deposit.depositId, badge, live: position.live };
  });
}
