/**
 * Price and tick conversions for a concentrated-liquidity pool (fase 8, F8-T3). Pure; shared by the server plan
 * and the range picker. Prices are human units of token1 per token0; ticks come from Slipstream (Uniswap V3)
 * `TickMath`, whose bounds this module reuses.
 */
import { MAX_TICK, MIN_TICK } from "@/server/live/clMath";

const LOG_BASE = Math.log(1.0001);

export type TickRange = { tickLower: number; tickUpper: number };
export type SnapMode = "floor" | "ceil" | "nearest";

/** Human price (token1 per token0) at a tick. */
export function tickToPrice(tick: number, decimals0: number, decimals1: number): number {
  return Math.pow(1.0001, tick) * Math.pow(10, decimals0 - decimals1);
}

/** Exact, unrounded tick of a human price (token1 per token0). */
export function priceToTick(price: number, decimals0: number, decimals1: number): number {
  if (!(price > 0) || !Number.isFinite(price)) throw new RangeError("PRICE");
  return Math.log(price / Math.pow(10, decimals0 - decimals1)) / LOG_BASE;
}

/** Lowest and highest ticks a position may use with this spacing. */
export function usableTickBounds(tickSpacing: number) {
  if (!Number.isInteger(tickSpacing) || tickSpacing <= 0) throw new RangeError("TICK_SPACING");
  return { min: Math.ceil(MIN_TICK / tickSpacing) * tickSpacing, max: Math.floor(MAX_TICK / tickSpacing) * tickSpacing };
}

/** The nearest valid tick (a multiple of the spacing inside the usable bounds). */
export function snapTick(tick: number, tickSpacing: number, mode: SnapMode = "nearest"): number {
  const { min, max } = usableTickBounds(tickSpacing);
  const ratio = tick / tickSpacing;
  const steps = mode === "floor" ? Math.floor(ratio) : mode === "ceil" ? Math.ceil(ratio) : Math.round(ratio);
  // `+ 0` turns a -0 into 0.
  return Math.min(max, Math.max(min, steps * tickSpacing)) + 0;
}

/** True when both ticks are valid for the spacing and the range is not empty. */
export function isValidRange(range: TickRange, tickSpacing: number): boolean {
  const { min, max } = usableTickBounds(tickSpacing);
  const valid = (tick: number) => Number.isInteger(tick) && tick % tickSpacing === 0 && tick >= min && tick <= max;
  return valid(range.tickLower) && valid(range.tickUpper) && range.tickLower < range.tickUpper;
}

/**
 * Ticks for a price range: the lower edge rounds down and the upper edge up, so the range always covers the
 * prices asked for, and an empty range widens to one spacing without leaving the usable bounds.
 */
export function rangeFromPrices(lowerPrice: number, upperPrice: number, decimals0: number, decimals1: number, tickSpacing: number): TickRange {
  if (!(upperPrice > lowerPrice)) throw new RangeError("RANGE");
  const { min, max } = usableTickBounds(tickSpacing);
  let tickLower = snapTick(priceToTick(lowerPrice, decimals0, decimals1), tickSpacing, "floor");
  let tickUpper = snapTick(priceToTick(upperPrice, decimals0, decimals1), tickSpacing, "ceil");
  // An empty range widens by one spacing inside the usable bounds: upwards, or downwards at the top bound.
  if (tickUpper <= tickLower) {
    if (tickLower + tickSpacing <= max) tickUpper = tickLower + tickSpacing;
    else [tickLower, tickUpper] = [max - tickSpacing, max];
  }
  return { tickLower: Math.max(min, tickLower), tickUpper };
}

/** Moves one edge of the range by whole spacings, keeping the range valid. */
export function stepRangeEdge(range: TickRange, edge: "lower" | "upper", steps: number, tickSpacing: number): TickRange {
  const { min, max } = usableTickBounds(tickSpacing);
  if (edge === "lower") {
    const tickLower = Math.min(range.tickUpper - tickSpacing, Math.max(min, range.tickLower + steps * tickSpacing));
    return { ...range, tickLower };
  }
  const tickUpper = Math.max(range.tickLower + tickSpacing, Math.min(max, range.tickUpper + steps * tickSpacing));
  return { ...range, tickUpper };
}

/** The full range of the pool. */
export function fullRange(tickSpacing: number): TickRange {
  const { min, max } = usableTickBounds(tickSpacing);
  return { tickLower: min, tickUpper: max };
}

/** Prices of the range edges as shown: inverted quotes swap and invert the edges. */
export function rangePrices(range: TickRange, decimals0: number, decimals1: number, inverted: boolean) {
  const lower = tickToPrice(range.tickLower, decimals0, decimals1);
  const upper = tickToPrice(range.tickUpper, decimals0, decimals1);
  return inverted ? { lower: 1 / upper, upper: 1 / lower } : { lower, upper };
}
