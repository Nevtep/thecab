/**
 * First step of the rebalance swap (fase 8, F8-T3): how much of the surplus token to sell so the balances match
 * the proportion of the new range. It models the swap inside the active liquidity of the current price, as
 * CryptoRange does, and solves for the amount that closes the gap after the price the swap itself moves.
 * The result only sizes the swap: the Slipstream Metaquoter gives the real output and the minimum out.
 */
import type { TickRange } from "./tickMath";

const Q96 = 2 ** 96;
const BISECTION_STEPS = 80;
/** A gap under 0.05 % of the value needs no swap. */
const NEEDS_SWAP = 0.0005;
/** The search stops once the gap is under 0.02 % of the value. */
const CONVERGED = 0.0002;

export type RebalanceSwap = {
  /** True sells token0 for token1. */
  zeroForOne: boolean;
  amountIn: bigint;
  /** Output of the model; informative only, the quote replaces it. */
  expectedOut: bigint;
  sqrtPriceX96After: bigint;
};

/** Token amounts (raw units) per unit of liquidity of the range at square-root price `s`. */
function perLiquidity(s: number, range: TickRange) {
  const sqrtLower = Math.pow(1.0001, range.tickLower / 2);
  const sqrtUpper = Math.pow(1.0001, range.tickUpper / 2);
  if (s <= sqrtLower) return { x: 1 / sqrtLower - 1 / sqrtUpper, y: 0 };
  if (s >= sqrtUpper) return { x: 0, y: sqrtUpper - sqrtLower };
  return { x: 1 / s - 1 / sqrtUpper, y: s - sqrtLower };
}

/** Value gap of token0 against the range proportion, in token1 units; positive means token0 is in surplus. */
function gap(s: number, range: TickRange, amount0: number, amount1: number) {
  const k = perLiquidity(s, range);
  const price = s * s;
  const value = amount0 * price + amount1;
  const share0 = (k.x * price) / (k.x * price + k.y);
  return { value, diff: amount0 * price - share0 * value, price };
}

const toBigInt = (value: number) => (value > 0 && Number.isFinite(value) ? BigInt(Math.floor(value)) : 0n);

export function sizeRebalanceSwap(input: {
  sqrtPriceX96: bigint;
  /** Active liquidity of the pool at the current price. */
  liquidity: bigint;
  /** Pool fee in pips (1e6). */
  feePips: number;
  range: TickRange;
  amount0: bigint;
  amount1: bigint;
}): RebalanceSwap | null {
  const s = Number(input.sqrtPriceX96) / Q96;
  const amount0 = Number(input.amount0);
  const amount1 = Number(input.amount1);
  const start = gap(s, input.range, amount0, amount1);
  if (!(start.value > 0)) return null;
  // The tolerance only skips a swap when every token the range needs is already there: minting an in-range position
  // with none of one token gives zero liquidity, however small that token's share.
  const needs = perLiquidity(s, input.range);
  const hasNeeded = (needs.x <= 0 || amount0 > 0) && (needs.y <= 0 || amount1 > 0);
  if (hasNeeded && Math.abs(start.diff) < start.value * NEEDS_SWAP) return null;

  const zeroForOne = start.diff > 0;
  const held = zeroForOne ? amount0 : amount1;
  if (!(held > 0)) return null;
  const liquidity = Number(input.liquidity);
  if (!(liquidity > 0)) throw new RangeError("NO_ACTIVE_LIQUIDITY");

  const afterFee = 1 - input.feePips / 1_000_000;
  const model = (amountIn: number) => {
    const net = amountIn * afterFee;
    const s2 = zeroForOne ? 1 / (1 / s + net / liquidity) : s + net / liquidity;
    const out = zeroForOne ? liquidity * (s - s2) : liquidity * (1 / s - 1 / s2);
    return { s2, out };
  };

  // Gap left after selling `amountIn`, in token1 units; it falls as more of the surplus token is sold.
  const gapAfter = (amountIn: number) => {
    const { s2, out } = model(amountIn);
    const next = gap(s2, input.range, amount0 + (zeroForOne ? -amountIn : out), amount1 + (zeroForOne ? out : -amountIn));
    return { ...next, surplus: zeroForOne ? next.diff : -next.diff };
  };

  // Bisection on the modelled gap: deterministic and bounded, where a damped correction can oscillate in a
  // shallow pool whose price the swap pushes out of the range.
  let low = 0;
  let high = held;
  let amountIn = held;
  if (gapAfter(held).surplus < 0) {
    for (let step = 0; step < BISECTION_STEPS; step += 1) {
      amountIn = (low + high) / 2;
      const after = gapAfter(amountIn);
      if (Math.abs(after.diff) < after.value * CONVERGED) break;
      if (after.surplus > 0) low = amountIn;
      else high = amountIn;
    }
  }

  const { s2, out } = model(amountIn);
  return {
    zeroForOne,
    amountIn: amountIn >= held ? (zeroForOne ? input.amount0 : input.amount1) : toBigInt(amountIn),
    expectedOut: toBigInt(out),
    sqrtPriceX96After: toBigInt(s2 * Q96),
  };
}
