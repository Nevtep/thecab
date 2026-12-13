import assert from "node:assert/strict";
import test from "node:test";

import { bollinger, ema, everyNthHour, sma } from "./indicators";

test("the simple moving average is null until the window is full, then the window mean", () => {
  assert.deepEqual(sma([1, 2, 3, 4], 3), [null, null, 2, 3]);
});

test("the exponential moving average starts at the first full window's mean and weights by 2/(n+1)", () => {
  const result = ema([1, 2, 3, 4, 5], 3);
  assert.deepEqual(result.slice(0, 3), [null, null, 2]);
  assert.equal(result[3], 2 + 0.5 * (4 - 2));
  assert.equal(result[4], 3 + 0.5 * (5 - 3));
});

test("Bollinger bands are the moving average ± k population standard deviations", () => {
  const values = [2, 4, 4, 4, 5, 5, 7, 9];
  const [band] = bollinger(values, 8, 2).slice(-1);
  assert.deepEqual(band, { lower: 5 - 2 * 2, middle: 5, upper: 5 + 2 * 2 });
  assert.equal(bollinger(values, 8, 2)[6], null);
});

test("4-hour closes keep only the hourly samples on UTC multiples of four hours", () => {
  const hour = 3_600_000;
  const start = Date.UTC(2026, 11, 10, 1);
  const points = Array.from({ length: 9 }, (_, index) => ({ time: start + index * hour, price: index }));
  assert.deepEqual(everyNthHour(points, 4).map((point) => point.price), [3, 7]);
});
