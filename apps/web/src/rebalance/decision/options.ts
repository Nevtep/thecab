/**
 * Options, ranking and status badge of the out-of-range decision panel (spec 020 FR-005, FR-006, FR-007, FR-012).
 * Pure. Every number comes from the driftless model in `./model` and the inputs given; technical indicators enter
 * only as the user-picked band edges of a "band" option (FR-006), never as a score (FR-004).
 */
import { rangeFromPrices, rangePrices } from "@/rebalance/tickMath";

import type { Band } from "./indicators";
import {
  breakEvenVolatility,
  coverageRatio,
  edgeImpermanentLoss,
  expectedDaysInRange,
  exitProbabilities,
  liquidityOfAmounts,
  rangeComposition,
  touchProbability,
  volatilityState,
  type VolatilityState,
} from "./model";

export const TOUCH_HORIZONS_HOURS = [6, 24, 72] as const;
/** FR-012: "Near the range" from a 24 h touch chance of 70% or more (user decision, 2026-12-10). */
export const NEAR_RANGE_TOUCH = 0.7;

export const DECISION_REASONS = {
  rewardRate: "reward_rate_unavailable",
  volatility: "volatility_unavailable",
  quotePrice: "quote_price_unavailable",
  band: "band_unavailable",
  priceOutsideBand: "price_outside_band",
  inRange: "position_in_range",
  breakEvenVolatility: "break_even_volatility_unavailable",
  volatilityNotPositive: "volatility_not_positive",
} as const;

type Window<T> = { day: T; week: T };
type PriceRange = { lower: number; upper: number };
type Amounts = { amount0: number; amount1: number };

export type DecisionInputs = {
  /** Live price, token1 per token0. */
  price: number;
  range: PriceRange;
  /** The position's live token amounts. */
  amounts: Amounts;
  decimals: { token0: number; token1: number };
  tickSpacing: number;
  feePips: number;
  /** USD price of token1 (the quote); null when unavailable. */
  quoteUsd: number | null;
  /** The position's measured AERO rate while in range, USD per day; null when unavailable. */
  rewardRatePerDayUsd: number | null;
  /** Annualized realized volatility of the 24 h and 7 d windows. */
  sigma: Window<number | null>;
  bands: { h1: Band | null; h4: Band | null };
  /** Distance the near edge moves past the price in the widened option (0.02 = 2%). */
  widenDistancePct: number;
};

export type ReRangeKind = "centered" | "widened" | "band_1h" | "band_4h";

export type ReRangeOption = {
  kind: ReRangeKind;
  /** Null when the option cannot be built (see reasonCodes). */
  range: PriceRange & { tickLower: number; tickUpper: number };
  swap: { sellToken: 0 | 1; amountIn: number; feeCostUsd: number | null } | null;
  exposure: Amounts;
  /** Liquidity of the new position in whole-token units (not raw), as the pool computes it; null when it cannot be. */
  liquidity: number | null;
  rewardRatePerDayUsd: number | null;
  ilUsd: { below: number | null; above: number | null };
  daysToCover: { below: number | null; above: number | null };
  expectedDays: Window<number | null>;
  coverage: Window<number | null>;
  reasonCodes: string[];
};

export type WaitOption = {
  kind: "wait";
  exitSide: "below" | "above" | null;
  distancePct: number | null;
  rateLostPerHourUsd: number | null;
  touch: Window<Record<(typeof TOUCH_HORIZONS_HOURS)[number], number | null>>;
  exposure: Amounts;
  reasonCodes: string[];
};

export type ExitOption = { kind: "exit"; exposure: Amounts; reasonCodes: string[] };
export type DecisionOption = ReRangeOption | WaitOption | ExitOption;
export type UnavailableOption = { kind: ReRangeKind; unavailable: true; reasonCodes: string[] };

export type DecisionResult = {
  options: DecisionOption[];
  unavailableOptions: UnavailableOption[];
  sigma: Window<number | null>;
  /** Break-even volatility of the centered re-range (same width as the current range). */
  sigmaStar: number | null;
  sigmaStates: Window<VolatilityState | null>;
  /** The current position kept as it is, when the price is inside its range. */
  current: { coverage: Window<number | null> };
  reasonCodes: string[];
};

const isReRange = (option: DecisionOption): option is ReRangeOption => option.kind !== "wait" && option.kind !== "exit";
const unique = (codes: string[]) => [...new Set(codes)];
const times = (value: number | null, factor: number | null) => (value === null || factor === null ? null : value * factor);
const over = (value: number | null, by: number | null) => (value === null || by === null || !(by > 0) ? null : value / by);

function exitSide(price: number, range: PriceRange): "below" | "above" | null {
  if (price < range.lower) return "below";
  if (price >= range.upper) return "above";
  return null;
}

const nonPositive = (sigma: Window<number | null>) => [sigma.day, sigma.week].some((value) => value !== null && !(value > 0));

function modelReasons(input: DecisionInputs) {
  return [
    ...(input.rewardRatePerDayUsd === null ? [DECISION_REASONS.rewardRate] : []),
    // FR-010: the model needs both windows; one missing is enough to withhold its actions.
    ...(input.sigma.day === null || input.sigma.week === null ? [DECISION_REASONS.volatility] : []),
    // A flat window (σ = 0) has no expected time in range in the driftless model: unsupported, not infinite.
    ...(nonPositive(input.sigma) ? [DECISION_REASONS.volatilityNotPositive] : []),
    ...(input.quoteUsd === null ? [DECISION_REASONS.quotePrice] : []),
  ];
}

function buildReRange(kind: ReRangeKind, target: PriceRange, input: DecisionInputs, currentLiquidity: number | null): ReRangeOption {
  const { price, amounts, quoteUsd } = input;
  const ticks = rangeFromPrices(target.lower, target.upper, input.decimals.token0, input.decimals.token1, input.tickSpacing);
  const snapped = rangePrices(ticks, input.decimals.token0, input.decimals.token1, false);
  const fee = input.feePips / 1_000_000;
  // Unit composition of the target range (one quote unit of value): the post-swap amounts must keep its ratio.
  const unit = rangeComposition({ price, ...snapped, valueQuote: 1 });
  let swap: ReRangeOption["swap"] = null;
  let exposure = { ...amounts };
  if (unit) {
    const { amount0: c0, amount1: c1 } = unit;
    // Selling x token0 receives x·p·(1−fee) token1: solve (A0 − x)·c1 = (A1 + x·p·(1−fee))·c0, and the mirror for token1.
    const sell0 = (amounts.amount0 * c1 - amounts.amount1 * c0) / (c1 + price * (1 - fee) * c0);
    const sell1 = (amounts.amount1 * c0 - amounts.amount0 * c1) / (c0 + (c1 * (1 - fee)) / price);
    if (sell0 > 0) {
      const amountIn = Math.min(sell0, amounts.amount0);
      swap = { sellToken: 0, amountIn, feeCostUsd: times(amountIn * price * fee, quoteUsd) };
      exposure = { amount0: amounts.amount0 - amountIn, amount1: amounts.amount1 + amountIn * price * (1 - fee) };
    } else if (sell1 > 0) {
      const amountIn = Math.min(sell1, amounts.amount1);
      swap = { sellToken: 1, amountIn, feeCostUsd: times(amountIn * fee, quoteUsd) };
      exposure = { amount0: amounts.amount0 + (amountIn * (1 - fee)) / price, amount1: amounts.amount1 - amountIn };
    }
  }
  const liquidity = liquidityOfAmounts({ price, ...snapped, ...exposure });
  const rate = liquidity && currentLiquidity && input.rewardRatePerDayUsd !== null
    ? input.rewardRatePerDayUsd * (liquidity / currentLiquidity)
    : null;
  const edge = edgeImpermanentLoss({ price, ...snapped, ...exposure });
  const ilUsd = { below: times(edge.below, quoteUsd), above: times(edge.above, quoteUsd) };
  const exits = exitProbabilities({ price, ...snapped });
  const expectedDays = {
    day: expectedDaysInRange({ price, ...snapped, sigmaAnnual: input.sigma.day }),
    week: expectedDaysInRange({ price, ...snapped, sigmaAnnual: input.sigma.week }),
  };
  const coverageAt = (days: number | null) => (ilUsd.below === null || ilUsd.above === null
    ? null
    : coverageRatio({ rewardRatePerDay: rate, expectedDays: days, il: { below: ilUsd.below, above: ilUsd.above }, exits }));
  return {
    kind,
    range: { ...snapped, ...ticks },
    swap,
    exposure,
    liquidity,
    rewardRatePerDayUsd: rate,
    ilUsd,
    daysToCover: { below: over(ilUsd.below, rate), above: over(ilUsd.above, rate) },
    expectedDays,
    coverage: { day: coverageAt(expectedDays.day), week: coverageAt(expectedDays.week) },
    reasonCodes: modelReasons(input),
  };
}

function targets(input: DecisionInputs): Array<{ kind: ReRangeKind; target: PriceRange | null; reasonCodes: string[] }> {
  const { price, range } = input;
  const halfWidth = Math.log(range.upper / range.lower) / 2;
  const side = exitSide(price, range);
  const band = (kind: "band_1h" | "band_4h", value: Band | null) => {
    // A band whose edges are not a positive price range has no ticks; it is unavailable, never clamped.
    if (!value || !(value.lower > 0 && value.upper > value.lower && Number.isFinite(value.upper))) {
      return { kind, target: null, reasonCodes: [DECISION_REASONS.band] };
    }
    if (!(price > value.lower && price < value.upper)) return { kind, target: null, reasonCodes: [DECISION_REASONS.priceOutsideBand] };
    return { kind, target: { lower: value.lower, upper: value.upper }, reasonCodes: [] };
  };
  return [
    { kind: "centered", target: { lower: price * Math.exp(-halfWidth), upper: price * Math.exp(halfWidth) }, reasonCodes: [] },
    side === null
      ? { kind: "widened", target: null, reasonCodes: [DECISION_REASONS.inRange] }
      : {
        kind: "widened",
        target: side === "below"
          ? { lower: price * (1 - input.widenDistancePct), upper: range.upper }
          : { lower: range.lower, upper: price * (1 + input.widenDistancePct) },
        reasonCodes: [],
      },
    band("band_1h", input.bands.h1),
    band("band_4h", input.bands.h4),
  ];
}

function buildWait(input: DecisionInputs): WaitOption {
  const side = exitSide(input.price, input.range);
  const edge = side === "below" ? input.range.lower : side === "above" ? input.range.upper : null;
  const touchFor = (sigmaAnnual: number | null) => Object.fromEntries(TOUCH_HORIZONS_HOURS.map((hours) => [
    hours,
    edge === null ? null : touchProbability({ price: input.price, edge, sigmaAnnual, hours }),
  ])) as WaitOption["touch"]["day"];
  return {
    kind: "wait",
    exitSide: side,
    distancePct: edge === null ? null : Math.abs(edge - input.price) / input.price,
    rateLostPerHourUsd: side === null || input.rewardRatePerDayUsd === null ? (side === null ? 0 : null) : input.rewardRatePerDayUsd / 24,
    touch: { day: touchFor(input.sigma.day), week: touchFor(input.sigma.week) },
    exposure: { ...input.amounts },
    reasonCodes: unique([
      ...(side === null ? [DECISION_REASONS.inRange] : []),
      ...(input.rewardRatePerDayUsd === null ? [DECISION_REASONS.rewardRate] : []),
      ...(input.sigma.day === null || input.sigma.week === null ? [DECISION_REASONS.volatility] : []),
      ...(nonPositive(input.sigma) ? [DECISION_REASONS.volatilityNotPositive] : []),
    ]),
  };
}

export function buildDecisionOptions(input: DecisionInputs): DecisionResult {
  const currentLiquidity = liquidityOfAmounts({ price: input.price, ...input.range, ...input.amounts });
  const built: ReRangeOption[] = [];
  const unavailableOptions: UnavailableOption[] = [];
  for (const entry of targets(input)) {
    if (entry.target) built.push(buildReRange(entry.kind, entry.target, input, currentLiquidity && currentLiquidity > 0 ? currentLiquidity : null));
    else unavailableOptions.push({ kind: entry.kind, unavailable: true, reasonCodes: entry.reasonCodes });
  }
  const rank = (option: ReRangeOption) => option.coverage.day ?? option.coverage.week ?? Number.NEGATIVE_INFINITY;
  const ranked = [...built].sort((left, right) => rank(right) - rank(left));

  const centered = built.find((option) => option.kind === "centered") ?? null;
  const sigmaStar = centered
    ? breakEvenVolatility({ sigmaAnnual: input.sigma.day, coverage: centered.coverage.day })
      ?? breakEvenVolatility({ sigmaAnnual: input.sigma.week, coverage: centered.coverage.week })
    : null;

  const inRange = exitSide(input.price, input.range) === null;
  const currentEdge = edgeImpermanentLoss({ price: input.price, ...input.range, ...input.amounts });
  const currentCoverage = (sigmaAnnual: number | null) => (!inRange || input.quoteUsd === null
    ? null
    : coverageRatio({
      rewardRatePerDay: input.rewardRatePerDayUsd,
      expectedDays: expectedDaysInRange({ price: input.price, ...input.range, sigmaAnnual }),
      il: { below: currentEdge.below * input.quoteUsd, above: currentEdge.above * input.quoteUsd },
      exits: exitProbabilities({ price: input.price, ...input.range }),
    }));

  return {
    options: [...ranked, buildWait(input), { kind: "exit", exposure: { ...input.amounts }, reasonCodes: [] }],
    unavailableOptions,
    sigma: input.sigma,
    sigmaStar,
    sigmaStates: {
      day: volatilityState({ sigmaAnnual: input.sigma.day, sigmaStar }),
      week: volatilityState({ sigmaAnnual: input.sigma.week, sigmaStar }),
    },
    current: { coverage: { day: currentCoverage(input.sigma.day), week: currentCoverage(input.sigma.week) } },
    reasonCodes: unique(modelReasons(input)),
  };
}

export type DecisionSummary = {
  leader: ReRangeKind;
  sigmaDay: number | null;
  sigmaWeek: number | null;
  bestCoverageDay: number | null;
  bestCoverageWeek: number | null;
  waitCostPerHourUsd: number | null;
  distancePct: number | null;
};

/** FR-007: the deciding numbers of the one-sentence summary; null when no re-range has a coverage. */
export function decisionSummary(result: DecisionResult): DecisionSummary | null {
  const leader = result.options.find(isReRange);
  const wait = result.options.find((option): option is WaitOption => option.kind === "wait");
  if (!leader || (leader.coverage.day === null && leader.coverage.week === null)) return null;
  return {
    leader: leader.kind,
    sigmaDay: result.sigma.day,
    sigmaWeek: result.sigma.week,
    bestCoverageDay: leader.coverage.day,
    bestCoverageWeek: leader.coverage.week,
    waitCostPerHourUsd: wait?.rateLostPerHourUsd ?? null,
    distancePct: wait?.distancePct ?? null,
  };
}

export type StatusBadge =
  | { kind: "in_range"; sigmaDay: number | null; covers: boolean | null }
  | { kind: "near_range"; touch24h: number }
  | { kind: "rerange_covers"; sigmaDay: number; sigmaStar: number }
  /** `weekDisagrees`: the 7-day volatility is at or below σ*. The 24 h window decides the badge (spec amendment, Q3). */
  | { kind: "volatility_above_break_even"; sigmaDay: number; sigmaWeek: number; sigmaStar: number; weekDisagrees: boolean }
  | { kind: "unavailable"; reasonCodes: string[] };

/** FR-012, in the order of its table (with the amendment for 24 h at or above σ* and 7 d at or below it). */
export function statusBadge(input: DecisionResult & { inRange: boolean }): StatusBadge {
  const { sigma, sigmaStar } = input;
  if (input.inRange) {
    const coverage = input.current.coverage.day;
    return { kind: "in_range", sigmaDay: sigma.day, covers: coverage === null ? null : coverage >= 1 };
  }
  // FR-012: missing inputs make the badge unavailable before any out-of-range row is chosen.
  if (input.reasonCodes.length > 0) return { kind: "unavailable", reasonCodes: input.reasonCodes };
  const wait = input.options.find((option): option is WaitOption => option.kind === "wait");
  const touch = wait?.touch.day[24] ?? null;
  if (sigma.day === null || sigma.week === null || touch === null) return { kind: "unavailable", reasonCodes: [DECISION_REASONS.volatility] };
  if (touch >= NEAR_RANGE_TOUCH) return { kind: "near_range", touch24h: touch };
  if (sigmaStar === null) return { kind: "unavailable", reasonCodes: [DECISION_REASONS.breakEvenVolatility] };
  if (sigma.day < sigmaStar) return { kind: "rerange_covers", sigmaDay: sigma.day, sigmaStar };
  // The approved table has no row for 24 h at or above σ* with 7 d at or below it. The short window decides (amendment, Q3):
  // the "near" test and the touch chance already use the 24 h window. The 7-day disagreement is carried, not a new badge.
  return { kind: "volatility_above_break_even", sigmaDay: sigma.day, sigmaWeek: sigma.week, sigmaStar, weekDisagrees: sigma.week <= sigmaStar };
}
