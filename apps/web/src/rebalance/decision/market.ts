/**
 * Market block of the out-of-range panel (spec 020 FR-003): the pair's closes on 1h, 4h and 1D from the stored USD
 * prices, Bollinger (20, 2) and MA and EMA 7/30/99 for display, and the realized volatility of the 24 h window
 * (1h closes) and the 7 d window (4h closes). Pure: the caller reads the stored prices.
 */
import { bollinger, ema, everyNthHour, sma, type Band } from "./indicators";
import { realizedVolatility, type RealizedVolatility, type TimedPrice } from "./model";

type UsdPrice = { pricedAt: Date; priceUsd: string };
type Pair = { token0: UsdPrice[]; token1: UsdPrice[] };

export type Candle = {
  time: number;
  price: number;
  ma: { 7: number | null; 30: number | null; 99: number | null };
  ema: { 7: number | null; 30: number | null; 99: number | null };
  bollinger: Band | null;
};

export type VolatilityWindow =
  | { status: "ok"; sigmaAnnual: number; asOf: string; samples: number }
  | { status: "unavailable"; reasonCode: string };

export type Market = {
  candles: { h1: Candle[]; h4: Candle[]; d1: Candle[] };
  volatility: { day: VolatilityWindow; week: VolatilityWindow };
  bands: { h1: Band | null; h4: Band | null };
};

/** Candles kept in the response per timeframe; indicators are computed on the whole stored series first. */
const KEEP = { h1: 7 * 24, h4: 17 * 6, d1: 120 } as const;

/** Token0 price in token1 at each instant both tokens have a stored USD price. */
export function pairSeries(token0: UsdPrice[], token1: UsdPrice[]): TimedPrice[] {
  const quote = new Map(token1.map((row) => [row.pricedAt.getTime(), Number(row.priceUsd)]));
  const series: TimedPrice[] = [];
  for (const row of token0) {
    const time = row.pricedAt.getTime();
    const base = Number(row.priceUsd);
    const divisor = quote.get(time);
    if (divisor && divisor > 0 && Number.isFinite(base) && base > 0) series.push({ time, price: base / divisor });
  }
  return series.sort((left, right) => left.time - right.time);
}

function candles(points: TimedPrice[], keep: number): Candle[] {
  const prices = points.map((point) => point.price);
  const [ma7, ma30, ma99] = [7, 30, 99].map((period) => sma(prices, period));
  const [ema7, ema30, ema99] = [7, 30, 99].map((period) => ema(prices, period));
  const bands = bollinger(prices, 20, 2);
  return points.map((point, index) => ({
    time: point.time,
    price: point.price,
    ma: { 7: ma7[index], 30: ma30[index], 99: ma99[index] },
    ema: { 7: ema7[index], 30: ema30[index], 99: ema99[index] },
    bollinger: bands[index],
  })).slice(-keep);
}

function window(result: RealizedVolatility): VolatilityWindow {
  return result.status === "ok"
    ? { status: "ok", sigmaAnnual: result.sigmaAnnual, asOf: new Date(result.endTime).toISOString(), samples: result.samples }
    : result;
}

/** The newest sample on or before `now`; its window is the one measured. */
function latest(points: TimedPrice[], now: Date) {
  return points.filter((point) => point.time <= now.getTime()).at(-1)?.time ?? null;
}

/** A window whose newest stored hour is older than this no longer describes the current state (spec 020, Q5). */
export const VOLATILITY_MAX_AGE_MS = 6 * 60 * 60 * 1000;
const STALE: VolatilityWindow = { status: "unavailable", reasonCode: "volatility_window_stale" };

export function buildMarket(input: { hourly: Pair; daily: Pair; now: Date }): Market {
  const h1Points = pairSeries(input.hourly.token0, input.hourly.token1);
  const h4Points = everyNthHour(h1Points, 4);
  const d1Points = pairSeries(input.daily.token0, input.daily.token1);
  const unavailable: VolatilityWindow = { status: "unavailable", reasonCode: "price_history_incomplete" };
  const endH1 = latest(h1Points, input.now);
  const endH4 = latest(h4Points, input.now);
  // The freshness test reads the newest stored hour for both windows: the 4h subsample may end up to 3 h earlier.
  const stale = endH1 !== null && input.now.getTime() - endH1 > VOLATILITY_MAX_AGE_MS;
  const h1 = candles(h1Points, KEEP.h1);
  const h4 = candles(h4Points, KEEP.h4);
  return {
    candles: { h1, h4, d1: candles(d1Points, KEEP.d1) },
    volatility: {
      day: endH1 === null ? unavailable : stale ? STALE : window(realizedVolatility({ points: h1Points, sampleHours: 1, windowHours: 24, endTime: endH1 })),
      week: endH4 === null ? unavailable : stale ? STALE : window(realizedVolatility({ points: h4Points, sampleHours: 4, windowHours: 168, endTime: endH4 })),
    },
    bands: { h1: h1.at(-1)?.bollinger ?? null, h4: h4.at(-1)?.bollinger ?? null },
  };
}

/**
 * When the price left the range, at the resolution of the stored hourly closes: the first close after the last one
 * inside it, searched only within the deposit's lifetime (from `openedAt`). Unknown when the opening is unknown, when
 * no close since the opening is inside (never in range, or the exit predates the stored history), or the last one is
 * still inside.
 */
const EXIT_STEP_MS = 60 * 60 * 1000;

export function exitTime(points: TimedPrice[], range: { lower: number; upper: number }, openedAt: number | null) {
  if (openedAt === null) return { exitedAt: null, reasonCode: "opened_at_unavailable" };
  const lifetime = points.filter((point) => point.time >= openedAt);
  const inside = (price: number) => price >= range.lower && price < range.upper;
  let lastInside = -1;
  for (const [index, point] of lifetime.entries()) if (inside(point.price)) lastInside = index;
  if (lastInside === -1) {
    const coversOpening = points.length > 0 && points[0]!.time <= openedAt;
    return { exitedAt: null, reasonCode: coversOpening ? "never_in_range_since_opening" : "exit_before_stored_history" };
  }
  const exit = lifetime[lastInside + 1];
  if (!exit) return { exitedAt: null, reasonCode: "exit_after_stored_history" };
  // A missing close between the last inside and the next one leaves the exit hour unknown; it is never assumed.
  if (exit.time - lifetime[lastInside]!.time !== EXIT_STEP_MS) return { exitedAt: null, reasonCode: "price_history_incomplete" };
  return { exitedAt: exit.time, reasonCode: null };
}
