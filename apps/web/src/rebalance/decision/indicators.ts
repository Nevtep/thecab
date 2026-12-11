/**
 * Technical indicators of the decision panel's chart (spec 020 FR-003). Context only: FR-004 forbids them from
 * entering any computed number, ranking or badge. Pure; each series is aligned with its input and null until
 * its window is full.
 */
import type { TimedPrice } from "./model";

export type Band = { lower: number; middle: number; upper: number };

export function sma(values: number[], period: number): Array<number | null> {
  return values.map((_, index) => {
    if (index + 1 < period) return null;
    let sum = 0;
    for (let offset = index + 1 - period; offset <= index; offset += 1) sum += values[offset];
    return sum / period;
  });
}

/** Seeded with the first full window's simple average, then `α = 2 / (n + 1)`. */
export function ema(values: number[], period: number): Array<number | null> {
  const alpha = 2 / (period + 1);
  const result: Array<number | null> = [];
  let previous: number | null = null;
  for (const [index, value] of values.entries()) {
    if (index + 1 < period) {
      result.push(null);
      continue;
    }
    if (previous === null) {
      let sum = 0;
      for (let offset = 0; offset < period; offset += 1) sum += values[offset];
      previous = sum / period;
    } else {
      previous = previous + alpha * (value - previous);
    }
    result.push(previous);
  }
  return result;
}

/** Moving average ± `k` population standard deviations of the window (Bollinger). */
export function bollinger(values: number[], period: number, k: number): Array<Band | null> {
  const middles = sma(values, period);
  return middles.map((middle, index) => {
    if (middle === null) return null;
    let sum = 0;
    for (let offset = index + 1 - period; offset <= index; offset += 1) sum += (values[offset] - middle) ** 2;
    const deviation = Math.sqrt(sum / period);
    return { lower: middle - k * deviation, middle, upper: middle + k * deviation };
  });
}

/** Closes of `n`-hour candles: the hourly samples that fall on a UTC multiple of `n` hours. */
export function everyNthHour(points: TimedPrice[], hours: number): TimedPrice[] {
  const step = hours * 3_600_000;
  return points.filter((point) => point.time % step === 0);
}
