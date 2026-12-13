import assert from "node:assert/strict";
import test from "node:test";

import {
  fullRange,
  isValidRange,
  priceToTick,
  rangeFromPrices,
  rangePrices,
  snapTick,
  stepRangeEdge,
  tickToPrice,
  usableTickBounds,
} from "./tickMath";

test("tick 0 is price 1 with equal decimals, and decimals shift the human price", () => {
  assert.equal(tickToPrice(0, 18, 18), 1);
  // WETH (18) / USDC (6): tick -198000 is 1.0001^-198000 * 1e12, about 2519.99 USDC per WETH.
  const price = tickToPrice(-198000, 18, 6);
  assert.ok(Math.abs(price - 2519.992) < 0.001, String(price));
  assert.ok(Math.abs(priceToTick(price, 18, 6) - -198000) < 1e-6);
});

test("price to tick inverts tick to price and rejects non positive prices", () => {
  for (const tick of [-887000, -62150, 0, 1, 50, 120000]) {
    assert.ok(Math.abs(priceToTick(tickToPrice(tick, 6, 8), 6, 8) - tick) < 1e-6, String(tick));
  }
  assert.throws(() => priceToTick(0, 18, 6), RangeError);
  assert.throws(() => priceToTick(Number.NaN, 18, 6), RangeError);
});

test("snapping lands on multiples of the spacing inside the usable bounds", () => {
  assert.equal(snapTick(-62173, 50, "floor"), -62200);
  assert.equal(snapTick(-62173, 50, "ceil"), -62150);
  assert.equal(snapTick(-62173, 50, "nearest"), -62150);
  assert.equal(snapTick(-62180, 50, "nearest"), -62200);
  assert.equal(snapTick(-0.2, 50, "nearest"), 0);
  assert.equal(Object.is(snapTick(-0.2, 50, "nearest"), -0), false);
  assert.deepEqual(usableTickBounds(50), { min: -887250, max: 887250 });
  assert.equal(snapTick(-900000, 50, "floor"), -887250);
  assert.equal(snapTick(900000, 50, "ceil"), 887250);
  assert.throws(() => usableTickBounds(0), RangeError);
});

test("a price range always becomes valid ticks that cover it", () => {
  const range = rangeFromPrices(2400, 2600, 18, 6, 50);
  assert.ok(isValidRange(range, 50));
  assert.ok(tickToPrice(range.tickLower, 18, 6) <= 2400);
  assert.ok(tickToPrice(range.tickUpper, 18, 6) >= 2600);
  // A range narrower than one spacing widens to one spacing.
  const narrow = rangeFromPrices(2500, 2500.01, 18, 6, 200);
  assert.ok(isValidRange(narrow, 200));
  assert.ok(narrow.tickUpper - narrow.tickLower >= 200);
  assert.throws(() => rangeFromPrices(10, 10, 18, 6, 50), RangeError);
});

test("range validity requires spacing multiples, order and bounds", () => {
  assert.equal(isValidRange({ tickLower: -100, tickUpper: 100 }, 50), true);
  assert.equal(isValidRange({ tickLower: -120, tickUpper: 100 }, 50), false);
  assert.equal(isValidRange({ tickLower: 100, tickUpper: 100 }, 50), false);
  assert.equal(isValidRange({ tickLower: 100, tickUpper: -100 }, 50), false);
  assert.equal(isValidRange(fullRange(50), 50), true);
  assert.equal(isValidRange({ tickLower: -887300, tickUpper: 0 }, 50), false);
});

test("stepping an edge moves one spacing and never empties the range", () => {
  const range = { tickLower: -100, tickUpper: 100 };
  assert.deepEqual(stepRangeEdge(range, "lower", -1, 50), { tickLower: -150, tickUpper: 100 });
  assert.deepEqual(stepRangeEdge(range, "upper", 1, 50), { tickLower: -100, tickUpper: 150 });
  assert.deepEqual(stepRangeEdge(range, "lower", 10, 50), { tickLower: 50, tickUpper: 100 });
  assert.deepEqual(stepRangeEdge(range, "upper", -10, 50), { tickLower: -100, tickUpper: -50 });
});

test("inverted quotes swap and invert the range edges", () => {
  const range = { tickLower: -62200, tickUpper: -61300 };
  const direct = rangePrices(range, 6, 8, false);
  const inverted = rangePrices(range, 6, 8, true);
  assert.ok(direct.lower < direct.upper && inverted.lower < inverted.upper);
  assert.ok(Math.abs(inverted.lower - 1 / direct.upper) < 1e-9);
  assert.ok(Math.abs(inverted.upper - 1 / direct.lower) < 1e-9);
});

test("a price range snapped onto the top bound widens downwards, never past it", async () => {
  const { rangeFromPrices: fromPrices, isValidRange: valid, tickToPrice: price } = await import("./tickMath");
  const top = price(887_260, 0, 0);
  const range = fromPrices(top, top * 1.00001, 0, 0, 100);
  assert.ok(valid(range, 100), JSON.stringify(range));
  const bottom = price(-887_260, 0, 0);
  assert.ok(valid(fromPrices(bottom * 0.99999, bottom, 0, 0, 100), 100));
});
