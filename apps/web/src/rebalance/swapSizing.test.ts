import assert from "node:assert/strict";
import test from "node:test";

import { getAmountsForLiquidity, getSqrtRatioAtTick } from "@/server/live/clMath";

import { sizeRebalanceSwap } from "./swapSizing";

const at0 = getSqrtRatioAtTick(0);
const deepPool = { sqrtPriceX96: at0, liquidity: 10n ** 30n, feePips: 500 };
const range = { tickLower: -1000, tickUpper: 1000 };

test("balances already in the range proportion need no swap", () => {
  const amounts = getAmountsForLiquidity({ sqrtRatioX96: at0, ...range, liquidity: 10n ** 20n });
  assert.equal(sizeRebalanceSwap({ ...deepPool, range, amount0: amounts.amount0, amount1: amounts.amount1 }), null);
});

test("only token0 into a symmetric range sells about half of it", () => {
  const swap = sizeRebalanceSwap({ ...deepPool, range, amount0: 10n ** 18n, amount1: 0n });
  assert.ok(swap);
  assert.equal(swap.zeroForOne, true);
  const share = Number(swap.amountIn) / 1e18;
  assert.ok(share > 0.49 && share < 0.51, String(share));
});

test("only token1 into a symmetric range sells about half of it", () => {
  const swap = sizeRebalanceSwap({ ...deepPool, range, amount0: 0n, amount1: 10n ** 18n });
  assert.ok(swap);
  assert.equal(swap.zeroForOne, false);
  const share = Number(swap.amountIn) / 1e18;
  assert.ok(share > 0.49 && share < 0.51, String(share));
});

test("a range entirely above the price needs only token0, so all token1 is sold", () => {
  const above = { tickLower: 1000, tickUpper: 2000 };
  const swap = sizeRebalanceSwap({ ...deepPool, range: above, amount0: 10n ** 18n, amount1: 5n * 10n ** 17n });
  assert.deepEqual(swap, { zeroForOne: false, amountIn: 5n * 10n ** 17n, expectedOut: swap?.expectedOut, sqrtPriceX96After: swap?.sqrtPriceX96After });
});

test("a shallow pool is corrected for the price impact of the swap itself", () => {
  // With little liquidity the swap moves the price, so it sells less than the no-impact half.
  const shallow = { sqrtPriceX96: at0, liquidity: 3n * 10n ** 18n, feePips: 500 };
  const swap = sizeRebalanceSwap({ ...shallow, range, amount0: 10n ** 18n, amount1: 0n });
  assert.ok(swap);
  const naive = sizeRebalanceSwap({ ...deepPool, range, amount0: 10n ** 18n, amount1: 0n });
  assert.ok(naive && swap.amountIn !== naive.amountIn);
  assert.ok(swap.sqrtPriceX96After < at0, "selling token0 lowers the price");
});

test("a range below the price sells all token0, and nothing to swap or no liquidity is explicit", () => {
  const below = { tickLower: -3000, tickUpper: -2000 };
  const sellAll = sizeRebalanceSwap({ ...deepPool, range: below, amount0: 10n ** 18n, amount1: 7n });
  assert.ok(sellAll && sellAll.zeroForOne && sellAll.amountIn === 10n ** 18n);
  assert.equal(sizeRebalanceSwap({ ...deepPool, range, amount0: 0n, amount1: 0n }), null);
  assert.throws(() => sizeRebalanceSwap({ ...deepPool, liquidity: 0n, range, amount0: 10n ** 18n, amount1: 0n }), /NO_ACTIVE_LIQUIDITY/);
});

test("a token the new range needs but the balance lacks always gets a swap, however small its share", () => {
  // At tick 1, [0, 10000] needs very little token1; with none of it the mint would get zero liquidity.
  const swap = sizeRebalanceSwap({ sqrtPriceX96: getSqrtRatioAtTick(1), liquidity: 10n ** 30n, feePips: 500, range: { tickLower: 0, tickUpper: 10000 }, amount0: 10n ** 18n, amount1: 0n });
  assert.ok(swap && swap.zeroForOne && swap.amountIn > 0n, JSON.stringify(swap, (_k, v) => (typeof v === "bigint" ? String(v) : v)));
});
