/**
 * Driftless range model of the out-of-range decision panel (spec 020, "Definitions", FR-004, FR-005). Pure and
 * deterministic. Prices are human units of token1 per token0; amounts are human token units; values are in
 * token1 (quote) units unless a caller converts them. Every function returns null instead of a guess when an input
 * is missing.
 *
 * Model: the log price is a Brownian motion without drift whose daily variance comes from the annualized realized
 * volatility (365 trading days, the market never closes). Under it, for log distances `d₁` to the lower edge and
 * `d₂` to the upper edge, `E[T] = d₁·d₂ / σ²`, the exit is below with probability `d₂ / (d₁ + d₂)`, and an edge at
 * log distance `d` is touched within `t` days with probability `2·Φ(−d / (σ·√t))` (reflection principle).
 */

export const DAYS_PER_YEAR = 365;

export type EdgeLoss = { below: number; above: number };
export type ExitProbabilities = { below: number; above: number };
export type VolatilityState = "below" | "near" | "above";

const valid = (value: number | null | undefined): value is number => typeof value === "number" && Number.isFinite(value);

/** Daily variance of an annualized volatility. */
export function dailyVariance(sigmaAnnual: number) {
  return (sigmaAnnual * sigmaAnnual) / DAYS_PER_YEAR;
}

function inRangeDistances(input: { price: number; lower: number; upper: number }) {
  const { price, lower, upper } = input;
  if (!(lower > 0) || !(upper > lower) || !(price > lower) || !(price < upper)) return null;
  return { d1: Math.log(price / lower), d2: Math.log(upper / price) };
}

/** `E[T] = d₁·d₂ / σ²` in days; null outside the range or without a volatility. */
export function expectedDaysInRange(input: { price: number; lower: number; upper: number; sigmaAnnual: number | null }) {
  const distances = inRangeDistances(input);
  if (!distances || !valid(input.sigmaAnnual) || input.sigmaAnnual <= 0) return null;
  return (distances.d1 * distances.d2) / dailyVariance(input.sigmaAnnual);
}

/** Exit below with `d₂ / (d₁ + d₂)`, above with `d₁ / (d₁ + d₂)`; null outside the range. */
export function exitProbabilities(input: { price: number; lower: number; upper: number }): ExitProbabilities | null {
  const distances = inRangeDistances(input);
  if (!distances) return null;
  const total = distances.d1 + distances.d2;
  return { below: distances.d2 / total, above: distances.d1 / total };
}

/** Abramowitz and Stegun 7.1.26; absolute error below 1.5e-7. */
function erf(x: number) {
  const t = 1 / (1 + 0.3275911 * Math.abs(x));
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return x >= 0 ? y : -y;
}

export function normalCdf(z: number) {
  return 0.5 * (1 + erf(z / Math.SQRT2));
}

/** Probability that the price touches `edge` within `hours`: `2·Φ(−|ln(edge/price)| / (σ·√t))`. */
export function touchProbability(input: { price: number; edge: number; sigmaAnnual: number | null; hours: number }) {
  if (!valid(input.sigmaAnnual) || input.sigmaAnnual <= 0 || !(input.price > 0) || !(input.edge > 0) || !(input.hours > 0)) return null;
  const distance = Math.abs(Math.log(input.edge / input.price));
  if (distance === 0) return 1;
  const spread = Math.sqrt(dailyVariance(input.sigmaAnnual) * (input.hours / 24));
  return Math.min(1, 2 * normalCdf(-distance / spread));
}

/**
 * Liquidity and token amounts of a range holding `valueQuote` (token1 units) at `price`. Below the range the
 * position is all token0, above it all token1.
 */
export function rangeComposition(input: { price: number; lower: number; upper: number; valueQuote: number }) {
  const { price, lower, upper, valueQuote } = input;
  if (!(lower > 0) || !(upper > lower) || !(price > 0) || !(valueQuote >= 0)) return null;
  const s = Math.sqrt(price);
  const sl = Math.sqrt(lower);
  const su = Math.sqrt(upper);
  const clamped = Math.min(Math.max(s, sl), su);
  const x = 1 / clamped - 1 / su;
  const y = clamped - sl;
  const perLiquidity = x * price + y;
  if (!(perLiquidity > 0)) return null;
  const liquidity = valueQuote / perLiquidity;
  return { liquidity, amount0: liquidity * x, amount1: liquidity * y };
}

/** Liquidity of a position holding these amounts in this range, as the pool computes it (the binding leg). */
export function liquidityOfAmounts(input: { price: number; lower: number; upper: number; amount0: number; amount1: number }) {
  const { price, lower, upper, amount0, amount1 } = input;
  if (!(lower > 0) || !(upper > lower) || !(price > 0)) return null;
  const sl = Math.sqrt(lower);
  const su = Math.sqrt(upper);
  const s = Math.sqrt(price);
  if (s <= sl) return amount0 / (1 / sl - 1 / su);
  if (s >= su) return amount1 / (su - sl);
  return Math.min(amount0 / (1 / s - 1 / su), amount1 / (s - sl));
}

/**
 * Impermanent loss against holding the same amounts when the price reaches each edge (token1 units):
 * below `amount1 × (1 − √(pₗ/p))`, above `amount0 × pₕ × (1 − √(p/pₕ))`.
 */
export function edgeImpermanentLoss(input: { price: number; lower: number; upper: number; amount0: number; amount1: number }): EdgeLoss {
  return {
    below: input.amount1 * (1 - Math.sqrt(input.lower / input.price)),
    above: input.amount0 * input.upper * (1 - Math.sqrt(input.price / input.upper)),
  };
}

/** Rewards during the expected stay over the exit-weighted edge loss; 1 is break-even with holding. */
export function coverageRatio(input: {
  rewardRatePerDay: number | null;
  expectedDays: number | null;
  il: EdgeLoss;
  exits: ExitProbabilities | null;
}) {
  if (!valid(input.rewardRatePerDay) || !valid(input.expectedDays) || !input.exits) return null;
  const expectedLoss = input.exits.below * input.il.below + input.exits.above * input.il.above;
  if (!(expectedLoss > 0)) return null;
  return (input.rewardRatePerDay * input.expectedDays) / expectedLoss;
}

/** `σ* = σ·√coverage`: the volatility at which the reward rate exactly covers the expected loss. */
export function breakEvenVolatility(input: { sigmaAnnual: number | null; coverage: number | null }) {
  if (!valid(input.sigmaAnnual) || !valid(input.coverage) || input.coverage < 0) return null;
  return input.sigmaAnnual * Math.sqrt(input.coverage);
}

/** Below, near (within ±10% of σ*) or above σ* (FR-005). */
export function volatilityState(input: { sigmaAnnual: number | null; sigmaStar: number | null }): VolatilityState | null {
  if (!valid(input.sigmaAnnual) || !valid(input.sigmaStar) || input.sigmaStar <= 0) return null;
  if (input.sigmaAnnual < input.sigmaStar * 0.9) return "below";
  if (input.sigmaAnnual > input.sigmaStar * 1.1) return "above";
  return "near";
}

export type TimedPrice = { time: number; price: number };
export type RealizedVolatility =
  | { status: "ok"; sigmaAnnual: number; endTime: number; samples: number }
  | { status: "unavailable"; reasonCode: "price_history_incomplete" };

/**
 * Annualized realized volatility of the window that ends at `endTime`: the root mean square of the log returns
 * between consecutive samples `sampleHours` apart (zero mean, as the driftless model assumes), scaled by the
 * samples per year. Every sample of the window must exist; a gap makes it unavailable, never interpolated.
 */
export function realizedVolatility(input: { points: TimedPrice[]; sampleHours: number; windowHours: number; endTime: number }): RealizedVolatility {
  const step = input.sampleHours * 3_600_000;
  const count = Math.round(input.windowHours / input.sampleHours);
  const byTime = new Map(input.points.map((point) => [point.time, point.price]));
  const prices: number[] = [];
  for (let index = count; index >= 0; index -= 1) {
    const price = byTime.get(input.endTime - index * step);
    if (!valid(price) || price <= 0) return { status: "unavailable", reasonCode: "price_history_incomplete" };
    prices.push(price);
  }
  let sum = 0;
  for (let index = 1; index < prices.length; index += 1) sum += Math.log(prices[index] / prices[index - 1]) ** 2;
  const perYear = (24 / input.sampleHours) * DAYS_PER_YEAR;
  return { status: "ok", sigmaAnnual: Math.sqrt((sum / count) * perYear), endTime: input.endTime, samples: count };
}
