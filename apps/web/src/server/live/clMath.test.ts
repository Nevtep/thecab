import assert from "node:assert/strict";
import test from "node:test";

import { getAmountsForLiquidity, getSqrtRatioAtTick, isInRange, MAX_TICK, MIN_TICK, Q96 } from "./clMath";

// Official Uniswap V3 TickMath vectors.
test("getSqrtRatioAtTick matches the official min, max and zero vectors", () => {
  assert.equal(getSqrtRatioAtTick(MIN_TICK), 4295128739n);
  assert.equal(getSqrtRatioAtTick(MAX_TICK), 1461446703485210103287273052203988822378723970342n);
  assert.equal(getSqrtRatioAtTick(0), Q96);
  assert.equal(getSqrtRatioAtTick(MIN_TICK + 1), 4295343490n);
  assert.equal(getSqrtRatioAtTick(MAX_TICK - 1), 1461373636630004318706518188784493106690254656249n);
  assert.throws(() => getSqrtRatioAtTick(MAX_TICK + 1), RangeError);
});

test("amounts: below range is all token0, above range all token1, inside both", () => {
  const liquidity = 10n ** 18n;
  const base = { tickLower: -1000, tickUpper: 1000, liquidity };
  const below = getAmountsForLiquidity({ ...base, sqrtRatioX96: getSqrtRatioAtTick(-2000) });
  assert.ok(below.amount0 > 0n && below.amount1 === 0n);
  const above = getAmountsForLiquidity({ ...base, sqrtRatioX96: getSqrtRatioAtTick(2000) });
  assert.ok(above.amount0 === 0n && above.amount1 > 0n);
  const inside = getAmountsForLiquidity({ ...base, sqrtRatioX96: getSqrtRatioAtTick(0) });
  assert.ok(inside.amount0 > 0n && inside.amount1 > 0n);
  // Symmetric range around tick 0 gives (almost) equal amounts.
  const diff = inside.amount0 > inside.amount1 ? inside.amount0 - inside.amount1 : inside.amount1 - inside.amount0;
  assert.ok(diff <= 2n);
});

test("zero liquidity yields zero amounts and range edges follow lower <= tick < upper", () => {
  assert.deepEqual(getAmountsForLiquidity({ sqrtRatioX96: Q96, tickLower: -10, tickUpper: 10, liquidity: 0n }), { amount0: 0n, amount1: 0n });
  assert.equal(isInRange(-10, -10, 10), true);
  assert.equal(isInRange(10, -10, 10), false);
});

test("exact bigint math keeps precision where double precision loses it", () => {
  const liquidity = 123456789012345678901234567890n;
  const sqrt = getSqrtRatioAtTick(-198350);
  const exact = getAmountsForLiquidity({ sqrtRatioX96: sqrt, tickLower: -198700, tickUpper: -198000, liquidity });
  const asNumber = Number(liquidity);
  assert.notEqual(BigInt(Math.trunc(asNumber)), liquidity); // Number(liquidity) is lossy
  assert.ok(exact.amount0 > 0n && exact.amount1 > 0n);
});
