/**
 * Liquidity and token amounts of a range (fase 8, F8-T3), exact bigint ports of Uniswap V3 `LiquidityAmounts`,
 * which Slipstream inherits, plus the slippage-protected minimums the Metarouter commands carry.
 */
import { getAmountsForLiquidity, getSqrtRatioAtTick, Q96 } from "@/server/live/clMath";

import type { TickRange } from "./tickMath";

const PIPS = 1_000_000n;

function ordered(a: bigint, b: bigint): [bigint, bigint] {
  return a > b ? [b, a] : [a, b];
}

export function getLiquidityForAmount0(sqrtA: bigint, sqrtB: bigint, amount0: bigint) {
  const [lower, upper] = ordered(sqrtA, sqrtB);
  return (amount0 * ((lower * upper) / Q96)) / (upper - lower);
}

export function getLiquidityForAmount1(sqrtA: bigint, sqrtB: bigint, amount1: bigint) {
  const [lower, upper] = ordered(sqrtA, sqrtB);
  return (amount1 * Q96) / (upper - lower);
}

/** Largest liquidity the amounts can mint at the price, as `NonfungiblePositionManager.mint` sizes it. */
export function getLiquidityForAmounts(sqrtPriceX96: bigint, range: TickRange, amount0: bigint, amount1: bigint) {
  const sqrtLower = getSqrtRatioAtTick(range.tickLower);
  const sqrtUpper = getSqrtRatioAtTick(range.tickUpper);
  if (sqrtPriceX96 <= sqrtLower) return getLiquidityForAmount0(sqrtLower, sqrtUpper, amount0);
  if (sqrtPriceX96 < sqrtUpper) {
    const liquidity0 = getLiquidityForAmount0(sqrtPriceX96, sqrtUpper, amount0);
    const liquidity1 = getLiquidityForAmount1(sqrtLower, sqrtPriceX96, amount1);
    return liquidity0 < liquidity1 ? liquidity0 : liquidity1;
  }
  return getLiquidityForAmount1(sqrtLower, sqrtUpper, amount1);
}

/** Amounts a mint of `amount0`/`amount1` would deposit at the price. */
export function depositedAmounts(sqrtPriceX96: bigint, range: TickRange, amount0: bigint, amount1: bigint) {
  const liquidity = getLiquidityForAmounts(sqrtPriceX96, range, amount0, amount1);
  return { liquidity, ...getAmountsForLiquidity({ sqrtRatioX96: sqrtPriceX96, ...range, liquidity }) };
}

/**
 * Square-root prices across ±slippage of the price, in 20 steps. Minimums are protected by price, not by a
 * percentage of each amount: in a narrow range a small price move changes the token split a lot, and an amount
 * minimum would then revert on harmless moves.
 */
export function priceBand(sqrtPriceX96: bigint, slippageBps: number): bigint[] {
  const fraction = slippageBps / 10_000;
  return Array.from({ length: 21 }, (_, index) => {
    const factor = Math.sqrt(1 - fraction + (2 * fraction * index) / 20);
    return (sqrtPriceX96 * BigInt(Math.round(factor * 1e12))) / 1_000_000_000_000n;
  });
}

/** Minimum amounts a removal of `liquidity` must give while the price stays inside the slippage band. */
export function removalMinimums(sqrtPriceX96: bigint, range: TickRange, liquidity: bigint, slippageBps: number) {
  let amount0Min: bigint | null = null;
  let amount1Min: bigint | null = null;
  for (const sqrt of priceBand(sqrtPriceX96, slippageBps)) {
    const amounts = getAmountsForLiquidity({ sqrtRatioX96: sqrt, ...range, liquidity });
    amount0Min = amount0Min === null || amounts.amount0 < amount0Min ? amounts.amount0 : amount0Min;
    amount1Min = amount1Min === null || amounts.amount1 < amount1Min ? amounts.amount1 : amount1Min;
  }
  return { amount0Min: amount0Min ?? 0n, amount1Min: amount1Min ?? 0n };
}

/** Minimum amounts a mint of `amount0`/`amount1` must deposit while the price stays inside the slippage band. */
export function mintMinimums(sqrtPriceX96: bigint, range: TickRange, amount0: bigint, amount1: bigint, slippageBps: number) {
  let amount0Min: bigint | null = null;
  let amount1Min: bigint | null = null;
  for (const sqrt of priceBand(sqrtPriceX96, slippageBps)) {
    const deposit = depositedAmounts(sqrt, range, amount0, amount1);
    amount0Min = amount0Min === null || deposit.amount0 < amount0Min ? deposit.amount0 : amount0Min;
    amount1Min = amount1Min === null || deposit.amount1 < amount1Min ? deposit.amount1 : amount1Min;
  }
  return { amount0Min: amount0Min ?? 0n, amount1Min: amount1Min ?? 0n };
}

/** Quoted output less the slippage the user chose; the quote, never an external price, sets it. */
export function minimumOut(quotedOut: bigint, slippageBps: number) {
  return (quotedOut * BigInt(10_000 - slippageBps)) / 10_000n;
}

/** Share of a balance in pips (1e6), rounded down; the Metarouter `BalanceSpend` mode 1. */
export function shareInPips(part: bigint, whole: bigint) {
  if (whole <= 0n || part <= 0n) return 0n;
  return part >= whole ? PIPS : (part * PIPS) / whole;
}

/**
 * The share a swap is encoded with and the amount the router will really spend for it: FundsLib computes a pips
 * spend as `Math.mulDiv(balance, pips, MAX_PIPS)`, rounded down. Quote, preview and mint math use `amount`.
 */
export function executableShare(part: bigint, balance: bigint) {
  const sharePips = shareInPips(part, balance);
  return { sharePips, amount: (balance * sharePips) / PIPS };
}

/**
 * True when some token the operation is expected to deliver has a minimum of zero: the band left the range on that
 * side, so a price move that way is not caught by any minimum.
 */
export function lacksPriceProtection(entries: ReadonlyArray<{ expected: bigint; minimum: bigint }>) {
  return entries.some((entry) => entry.expected > 0n && entry.minimum === 0n);
}

/** Square-root price after the price moves by `fraction` (negative: down). */
function movedSqrt(sqrtPriceX96: bigint, fraction: number) {
  return (sqrtPriceX96 * BigInt(Math.round(Math.sqrt(1 + fraction) * 1e12))) / 1_000_000_000_000n;
}

/**
 * Whether a batch without a swap reverts when the price leaves the slippage band, per direction: the exit's or the
 * mint's minimums must fail one basis point past the band. A batch whose amounts do not depend on the price there
 * (one token in and out, out of range on both sides) has no price bound at all.
 */
export function batchPriceBound(input: {
  sqrtPriceX96: bigint;
  slippageBps: number;
  exitRange: TickRange;
  liquidity: bigint;
  exitMinimums: { amount0Min: bigint; amount1Min: bigint };
  /** Router balance beyond the principal (fees, funds), which does not move with the price. */
  extra0: bigint;
  extra1: bigint;
  newRange: TickRange;
  mintMinimums: { amount0Min: bigint; amount1Min: bigint };
}) {
  const past = (input.slippageBps + 1) / 10_000;
  const bounded = (sqrt: bigint) => {
    const exit = getAmountsForLiquidity({ sqrtRatioX96: sqrt, ...input.exitRange, liquidity: input.liquidity });
    if (exit.amount0 < input.exitMinimums.amount0Min || exit.amount1 < input.exitMinimums.amount1Min) return true;
    const deposit = depositedAmounts(sqrt, input.newRange, exit.amount0 + input.extra0, exit.amount1 + input.extra1);
    return deposit.amount0 < input.mintMinimums.amount0Min || deposit.amount1 < input.mintMinimums.amount1Min;
  };
  return { down: bounded(movedSqrt(input.sqrtPriceX96, -past)), up: bounded(movedSqrt(input.sqrtPriceX96, past)) };
}

export { PIPS };
