import assert from "node:assert/strict";
import test from "node:test";

import { getAmountsForLiquidity, getSqrtRatioAtTick } from "@/server/live/clMath";

import {
  batchPriceBound,
  executableShare,
  lacksPriceProtection,
  depositedAmounts,
  getLiquidityForAmounts,
  minimumOut,
  mintMinimums,
  priceBand,
  removalMinimums,
  shareInPips,
} from "./amounts";

const range = { tickLower: -1000, tickUpper: 1000 };

test("liquidity for amounts round-trips through the amounts of that liquidity", () => {
  const sqrt = getSqrtRatioAtTick(0);
  const liquidity = 10n ** 18n;
  const amounts = getAmountsForLiquidity({ sqrtRatioX96: sqrt, ...range, liquidity });
  const back = getLiquidityForAmounts(sqrt, range, amounts.amount0, amounts.amount1);
  // Rounding down on both sides loses at most a few units of liquidity.
  assert.ok(liquidity - back >= 0n && liquidity - back < 10n ** 6n, String(liquidity - back));
});

test("out of range only one token counts", () => {
  const below = getSqrtRatioAtTick(-2000);
  const above = getSqrtRatioAtTick(2000);
  assert.ok(getLiquidityForAmounts(below, range, 10n ** 18n, 0n) > 0n);
  assert.equal(getLiquidityForAmounts(below, range, 0n, 10n ** 18n), 0n);
  assert.ok(getLiquidityForAmounts(above, range, 0n, 10n ** 18n) > 0n);
  assert.equal(getLiquidityForAmounts(above, range, 10n ** 18n, 0n), 0n);
});

test("a deposit uses no more than the amounts given and the scarce side limits it", () => {
  const sqrt = getSqrtRatioAtTick(0);
  const deposit = depositedAmounts(sqrt, range, 10n ** 18n, 10n ** 17n);
  assert.ok(deposit.amount0 <= 10n ** 18n && deposit.amount1 <= 10n ** 17n);
  // token1 is scarce, so it is (almost) all used and token0 is not.
  assert.ok(10n ** 17n - deposit.amount1 < 10n);
  assert.ok(deposit.amount0 < 2n * 10n ** 17n);
});

test("the price band spans ±slippage of the price", () => {
  const sqrt = getSqrtRatioAtTick(0);
  const band = priceBand(sqrt, 50);
  assert.equal(band.length, 21);
  const priceRatio = (value: bigint) => Number((value * value * 10n ** 12n) / (sqrt * sqrt)) / 1e12;
  assert.ok(Math.abs(priceRatio(band[0]) - 0.995) < 1e-9);
  assert.ok(Math.abs(priceRatio(band[20]) - 1.005) < 1e-9);
  assert.ok(Math.abs(priceRatio(band[10]) - 1) < 1e-9);
});

test("removal minimums stay under what the removal gives anywhere in the band", () => {
  const sqrt = getSqrtRatioAtTick(0);
  const liquidity = 10n ** 18n;
  const mins = removalMinimums(sqrt, range, liquidity, 50);
  for (const point of priceBand(sqrt, 50)) {
    const amounts = getAmountsForLiquidity({ sqrtRatioX96: point, ...range, liquidity });
    assert.ok(amounts.amount0 >= mins.amount0Min && amounts.amount1 >= mins.amount1Min);
  }
  const atPrice = getAmountsForLiquidity({ sqrtRatioX96: sqrt, ...range, liquidity });
  assert.ok(mins.amount0Min > 0n && mins.amount0Min < atPrice.amount0);
});

test("mint minimums stay under the deposit anywhere in the band and fail outside it", () => {
  const sqrt = getSqrtRatioAtTick(0);
  const amounts = getAmountsForLiquidity({ sqrtRatioX96: sqrt, ...range, liquidity: 10n ** 18n });
  const mins = mintMinimums(sqrt, range, amounts.amount0, amounts.amount1, 50);
  for (const point of priceBand(sqrt, 50)) {
    const deposit = depositedAmounts(point, range, amounts.amount0, amounts.amount1);
    assert.ok(deposit.amount0 >= mins.amount0Min && deposit.amount1 >= mins.amount1Min);
  }
  // A 2 % move breaks at least one minimum: the mint would revert, which is what slippage protection means.
  const moved = depositedAmounts(getSqrtRatioAtTick(200), range, amounts.amount0, amounts.amount1);
  assert.ok(moved.amount0 < mins.amount0Min || moved.amount1 < mins.amount1Min);
});

test("minimum out and shares in pips round down", () => {
  assert.equal(minimumOut(1_000_000n, 50), 995_000n);
  assert.equal(minimumOut(999n, 50), 994n);
  assert.equal(shareInPips(1n, 3n), 333_333n);
  assert.equal(shareInPips(5n, 5n), 1_000_000n);
  assert.equal(shareInPips(6n, 5n), 1_000_000n);
  assert.equal(shareInPips(0n, 5n), 0n);
  assert.equal(shareInPips(1n, 0n), 0n);
});

test("a swap share is encoded first and its executable amount is what the router will spend", () => {
  // FundsLib: Math.mulDiv(balance, pips, MAX_PIPS), rounded down.
  assert.deepEqual(executableShare(976_562n, 1_000_000_000n), { sharePips: 976n, amount: 976_000n });
  assert.deepEqual(executableShare(5n, 5n), { sharePips: 1_000_000n, amount: 5n });
  assert.deepEqual(executableShare(0n, 5n), { sharePips: 0n, amount: 0n });
});

test("a minimum that rounds to zero while the token is expected means no price protection", () => {
  assert.equal(lacksPriceProtection([{ expected: 10n, minimum: 0n }]), true);
  assert.equal(lacksPriceProtection([{ expected: 0n, minimum: 0n }, { expected: 10n, minimum: 9n }]), false);
});

test("minimums are the band's lowest amounts with integer rounding only, no extra haircut", () => {
  const sqrt = getSqrtRatioAtTick(0);
  const liquidity = 10n ** 18n;
  const full = { tickLower: -887200, tickUpper: 887200 };
  const mins = removalMinimums(sqrt, full, liquidity, 1);
  const band = priceBand(sqrt, 1).map((point) => getAmountsForLiquidity({ sqrtRatioX96: point, ...full, liquidity }));
  assert.equal(mins.amount0Min, band.reduce((min, a) => (a.amount0 < min ? a.amount0 : min), band[0].amount0));
  assert.equal(mins.amount1Min, band.reduce((min, a) => (a.amount1 < min ? a.amount1 : min), band[0].amount1));
  // Copilot's case: with 1 bps slippage a move to tick 10 (about 10 bps) must break a minimum.
  const moved = getAmountsForLiquidity({ sqrtRatioX96: getSqrtRatioAtTick(10), ...full, liquidity });
  assert.ok(moved.amount0 < mins.amount0Min || moved.amount1 < mins.amount1Min);
});

test("a batch whose amounts do not change with the price has no price bound", () => {
  const sqrt = getSqrtRatioAtTick(0);
  const liquidity = 10n ** 18n;
  // Copilot's case: no swap, from [1000, 2000] to [2000, 3000] at tick 0, only token0 in and out.
  const exitRange = { tickLower: 1000, tickUpper: 2000 };
  const newRange = { tickLower: 2000, tickUpper: 3000 };
  const exit = getAmountsForLiquidity({ sqrtRatioX96: sqrt, ...exitRange, liquidity });
  const insensitive = batchPriceBound({
    sqrtPriceX96: sqrt, slippageBps: 50, exitRange, liquidity, exitMinimums: removalMinimums(sqrt, exitRange, liquidity, 50),
    extra0: 0n, extra1: 0n, newRange, mintMinimums: mintMinimums(sqrt, newRange, exit.amount0, exit.amount1, 50),
  });
  assert.deepEqual(insensitive, { down: false, up: false });
  // A position across the price is bounded both ways.
  const across = { tickLower: -1000, tickUpper: 1000 };
  const amounts = getAmountsForLiquidity({ sqrtRatioX96: sqrt, ...across, liquidity });
  assert.deepEqual(batchPriceBound({
    sqrtPriceX96: sqrt, slippageBps: 50, exitRange: across, liquidity, exitMinimums: removalMinimums(sqrt, across, liquidity, 50),
    extra0: 0n, extra1: 0n, newRange: across, mintMinimums: mintMinimums(sqrt, across, amounts.amount0, amounts.amount1, 50),
  }), { down: true, up: true });
});
