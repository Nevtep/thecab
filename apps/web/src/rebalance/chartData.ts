/**
 * Data of the range picker (fase 8, F8-T5): the pool's active liquidity per tick-spacing segment, rebuilt from
 * `pool.ticks(t).liquidityNet` around the current tick, and the pool price history paired from stored daily USD
 * prices. No value is interpolated or guessed: a day without both prices is left out.
 */

export type LiquiditySegment = { tickLower: number; tickUpper: number; liquidity: bigint };

export function segmentStart(tick: number, tickSpacing: number) {
  return Math.floor(tick / tickSpacing) * tickSpacing;
}

/**
 * Active liquidity of `segments` spacings on each side of the current one. Crossing an initialized tick upward adds
 * its `liquidityNet`; crossing it downward subtracts it, as the pool does when the price moves.
 */
export function liquidityProfile(input: {
  tick: number;
  tickSpacing: number;
  liquidity: bigint;
  segments: number;
  liquidityNet: (tick: number) => bigint;
}): LiquiditySegment[] {
  const { tickSpacing: spacing } = input;
  const start = segmentStart(input.tick, spacing);
  const below: LiquiditySegment[] = [];
  let down = input.liquidity;
  for (let edge = start; edge > start - input.segments * spacing; edge -= spacing) {
    down -= input.liquidityNet(edge);
    below.unshift({ tickLower: edge - spacing, tickUpper: edge, liquidity: down });
  }
  const above: LiquiditySegment[] = [];
  let up = input.liquidity;
  for (let edge = start + spacing; edge <= start + input.segments * spacing; edge += spacing) {
    up += input.liquidityNet(edge);
    above.push({ tickLower: edge, tickUpper: edge + spacing, liquidity: up });
  }
  return [...below, { tickLower: start, tickUpper: start + spacing, liquidity: input.liquidity }, ...above];
}

export type PricePoint = { timestamp: string; price: number };
type UsdPrice = { pricedAt: Date; priceUsd: string };

const dayOf = (date: Date) => date.toISOString().slice(0, 10);

/** Pool price (token1 per token0) per day, from the two tokens' stored USD prices of the same day. */
export function pairPriceHistory(token0: UsdPrice[], token1: UsdPrice[]): PricePoint[] {
  const usd1 = new Map(token1.map((row) => [dayOf(row.pricedAt), Number(row.priceUsd)]));
  const byDay = new Map<string, number>();
  for (const row of token0) {
    const day = dayOf(row.pricedAt);
    const quote = usd1.get(day);
    const base = Number(row.priceUsd);
    if (quote && quote > 0 && Number.isFinite(base)) byDay.set(day, base / quote);
  }
  return [...byDay].sort(([left], [right]) => left.localeCompare(right)).map(([timestamp, price]) => ({ timestamp, price }));
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Median absolute relative change between prices of consecutive calendar days; a change across a missing day is
 * not a daily move. Null when no pair of consecutive days exists.
 */
export function typicalDailyMove(points: PricePoint[]): number | null {
  const changes: number[] = [];
  for (let index = 1; index < points.length; index += 1) {
    const gap = Date.parse(points[index].timestamp) - Date.parse(points[index - 1].timestamp);
    if (gap === DAY_MS) changes.push(Math.abs(points[index].price / points[index - 1].price - 1));
  }
  if (changes.length === 0) return null;
  changes.sort((a, b) => a - b);
  const middle = Math.floor(changes.length / 2);
  return changes.length % 2 ? changes[middle] : (changes[middle - 1] + changes[middle]) / 2;
}
