/**
 * Range picker behaviour (fase 8, F8-T5), kept pure so the chart component only renders: shortcuts, dragging an
 * edge and editing the shown minimum or maximum. Every result is a valid range for the pool's tick spacing.
 */
import { fullRange, priceToTick, rangeFromPrices, snapTick, stepRangeEdge, tickToPrice, usableTickBounds, type TickRange } from "./tickMath";

export type RangeShortcut = "current_width" | "one_tick" | "daily_move" | "full";
export type DisplayedEdge = "min" | "max";

type PoolView = { tick: number; tickSpacing: number; decimals0: number; decimals1: number };

export function rangeShortcut(kind: RangeShortcut, input: PoolView & { current: TickRange; dailyMove: number | null }): TickRange | null {
  const { tick, tickSpacing: spacing } = input;
  if (kind === "full") return fullRange(spacing);
  const { min, max } = usableTickBounds(spacing);
  if (kind === "current_width") {
    // The same width, centred on the price and shifted as a whole to stay inside the usable bounds.
    const width = Math.min(input.current.tickUpper - input.current.tickLower, max - min);
    const tickLower = Math.min(max - width, Math.max(min, snapTick(tick - width / 2, spacing, "floor")));
    return { tickLower, tickUpper: tickLower + width };
  }
  if (kind === "one_tick") {
    // One spacing beyond the price on each side, snapped (and so clamped) after the offset.
    const tickLower = snapTick(Math.floor(tick / spacing) * spacing - spacing, spacing, "floor");
    const tickUpper = snapTick(Math.ceil(tick / spacing) * spacing + spacing, spacing, "ceil");
    return tickUpper > tickLower ? { tickLower, tickUpper } : { tickLower: tickUpper - spacing, tickUpper };
  }
  if (input.dailyMove === null || !(input.dailyMove > 0) || input.dailyMove >= 1) return null;
  const price = tickToPrice(tick, input.decimals0, input.decimals1);
  return rangeFromPrices(price * (1 - input.dailyMove), price * (1 + input.dailyMove), input.decimals0, input.decimals1, spacing);
}

/** Moves the edge nearer to the pointer (or the one being held) to the pointer's nearest valid tick. */
export function dragEdge(range: TickRange, pointerTick: number, tickSpacing: number, held?: "lower" | "upper"): TickRange {
  const edge = held ?? (Math.abs(pointerTick - range.tickLower) <= Math.abs(pointerTick - range.tickUpper) ? "lower" : "upper");
  const target = snapTick(pointerTick, tickSpacing);
  const current = edge === "lower" ? range.tickLower : range.tickUpper;
  return stepRangeEdge(range, edge, (target - current) / tickSpacing, tickSpacing);
}

/** Inverted quotes show 1 / price, so the shown minimum is the upper tick. */
function tickEdge(edge: DisplayedEdge, inverted: boolean): "lower" | "upper" {
  return (edge === "min") !== inverted ? "lower" : "upper";
}

/** One tick spacing up (+1) or down (-1) on the shown price of an edge. */
export function stepDisplayedEdge(range: TickRange, edge: DisplayedEdge, direction: 1 | -1, inverted: boolean, tickSpacing: number): TickRange {
  return stepRangeEdge(range, tickEdge(edge, inverted), inverted ? -direction : direction, tickSpacing);
}

/** A typed price for one shown edge, snapped to the nearest valid tick; null when it is not a price. */
export function editDisplayedEdge(
  range: TickRange,
  edge: DisplayedEdge,
  shownPrice: number,
  inverted: boolean,
  decimals0: number,
  decimals1: number,
  tickSpacing: number,
): TickRange | null {
  if (!(shownPrice > 0) || !Number.isFinite(shownPrice)) return null;
  const price = inverted ? 1 / shownPrice : shownPrice;
  const target = snapTick(priceToTick(price, decimals0, decimals1), tickSpacing);
  const side = tickEdge(edge, inverted);
  const current = side === "lower" ? range.tickLower : range.tickUpper;
  return stepRangeEdge(range, side, (target - current) / tickSpacing, tickSpacing);
}
